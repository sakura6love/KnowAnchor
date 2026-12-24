import json,tempfile,unittest,os,subprocess,sys
from pathlib import Path
from unittest.mock import patch
import pymupdf
from fastapi.testclient import TestClient
from backend.app import config,db
from backend.app.main import app
from backend.app.core.dynamic_aligner import align
from backend.app.core.retriever import words
from backend.app.core.evidence_verifier import verify
from backend.app.core.pdf_parser import parse

def make_pdf():
    doc=pymupdf.open()
    for angle,body in enumerate(["Cache eviction removes cold entries.","FIFO serves requests.","A mutex lock protects resources."]):
        page=doc.new_page(width=400,height=500)
        page.insert_text((30,24),"HEADER")
        page.insert_text((30,120),body)
        page.insert_text((30,480),str(angle+1))
        page.set_rotation(90 if angle==1 else 0)
    doc.set_toc([[1,value,index] for index,value in enumerate(["Storage","Queue","Concurrency"],1)])
    return doc.tobytes()

class General(unittest.TestCase):
    def setUp(self):
        temp=tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        settings=patch.multiple(config,DATA=Path(temp.name),MODEL=None,CHAT=None)
        settings.start()
        self.addCleanup(settings.stop)
        self.client=self.enterContext(TestClient(app))
        self.raw=make_pdf()
        self.rows=parse(self.raw)["rows"]
        response=self.client.post("/api/courses",data={"name":"Probe"},files={"file":("reader.pdf",self.raw)})
        self.course=response.json()
        self.path=f"/api/{self.course}"

    def send(self,index,text):
        payload=dict(id=str(index),text=text,time=index*1000,kind="text")
        return self.client.post(self.path+"/events",data={"payload":json.dumps(payload)}).json()["result"]

    def state(self):
        return self.client.get(self.path+"/state").json()

    def test_upload_rotation(self):
        self.send(1,"FIFO")
        hit=self.state()["events"][0]["result"]["candidates"][0]
        self.assertEqual(hit["concept"],"FIFO")
        self.assertEqual(hit["page"],2)
        with pymupdf.open(stream=self.client.get(self.path+"/book").content,filetype="pdf") as doc:
            page=doc[1]
            pix=page.get_pixmap(matrix=pymupdf.Matrix(2,2),colorspace=pymupdf.csGRAY)
            left,top,width,height=hit["bbox"]
            ink=[(pos%pix.width/pix.width,pos//pix.width/pix.height) for pos,value in enumerate(pix.samples) if value<120 and .7<pos%pix.width/pix.width<.83]
            self.assertTrue(ink)
            self.assertTrue(all(left<=x<=left+width and top<=y<=top+height for x,y in ink))
        self.assertFalse(any(row["quote"]=="HEADER" and row["page"]!=2 for row in self.rows))

    def test_cache_backfill(self):
        self.assertEqual(self.send(1,"缓存")["status"],"pending")
        self.assertEqual(self.send(2,"把很久不用的缓存条目踢掉")["status"],"confirmed")
        updated=self.state()["events"][0]["result"]
        self.assertEqual(updated["backfill_update"]["new_concept"],"Cache eviction")
        self.assertEqual(self.send(3,"Cache eviction 是哪种机制？")["status"],"confirmed")

    def test_negative(self):
        self.assertEqual(self.send(1,"周末去公园野餐吧")["status"],"unmatched")
        self.assertEqual(self.send(2,"可能是 FIFO")["status"],"pending")
        item=dict(score=.05,quote="Some words",aliases=[],hits=["some"],
                  score_breakdown=dict(coverage=.1,S_fused=.05))
        self.assertEqual(verify("some","",[item],False)["status"],"unmatched")
        self.assertEqual(words("OS RR CPU FIFO LIFO LRU B+ X"),"OS RR CPU FIFO LIFO LRU B+ X".split())

    def test_memory(self):
        self.send(1,"FIFO")
        response=self.client.post(self.path+"/aliases",json={"phrase":"排排坐","chapter":"Queue","term":"FIFO","context_hint":"作业"})
        key=response.json()[0]["id"]
        self.assertEqual(self.send(2,"排排坐")["status"],"unmatched")
        self.assertEqual(self.send(3,"作业排排坐")["status"],"confirmed")
        self.client.delete(self.path+f"/aliases/{key}")
        self.assertEqual(self.send(4,"作业排排坐")["status"],"unmatched")
        self.assertEqual(self.state()["aliases"][0]["hit_count"],1)

    def test_jump(self):
        for index in range(1,5):
            self.send(index,"FIFO")
        self.send(5,"Cache eviction")
        self.assertTrue(self.send(6,"Cache eviction")["chapter_jump"])

    def test_stub_cache_restart(self):
        def fixture(endpoint,body):
            return {"data":[{"index":index,"embedding":[1,0] if "cache" in value.lower() else [0,1]}
                            for index,value in enumerate(body["input"])]}
        with patch.object(config,"MODEL","fixture"),patch("backend.app.core.retriever.request",fixture):
            self.send(1,"Cache eviction")
        program="""
from backend.app import db,config
from backend.app.core.retriever import dense
import json
db.init()
config.MODEL="fixture"
with db.database() as conn:
    rows=json.loads(conn.execute("SELECT book FROM courses WHERE id=2").fetchone()[0])["rows"]
    assert len(db.entries(conn,2))==1
    assert max(dense(conn,2,rows,"Cache eviction"))==1
"""
        subprocess.run([sys.executable,"-c",program],env=dict(os.environ,KA_DATA=str(config.DATA),KA_KEY=""),check=True)
