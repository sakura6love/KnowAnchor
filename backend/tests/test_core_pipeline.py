import tempfile,unittest
from pathlib import Path
from unittest.mock import patch
from fastapi.testclient import TestClient
from backend.app import config
from backend.app.main import app
from backend.app.core import pdf_parser,alias_memory
from backend.app.core.dynamic_aligner import align

class Pipeline(unittest.TestCase):
    def setUp(self):
        temp=tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        env=patch.multiple(config,DATA=Path(temp.name),MODEL=None,CHAT=None)
        env.start()
        self.addCleanup(env.stop)
        self.rows=pdf_parser.parse(pdf_parser.sample())["rows"]

    def test_evidence(self):
        self.assertEqual(align(self.rows,"食堂菜单")["status"],"unmatched")
        self.assertEqual(align(self.rows,"是不是分页？")["status"],"pending")
        self.assertEqual(align(self.rows,"页表")["candidates"][0]["page"],2)

    def test_memory(self):
        aliases=[dict(course=1,active=1,phrase="挨个跑",term="Round Robin",chapter="A")]
        self.assertFalse(list(alias_memory.scoped("挨个跑","","B",["A","C","B"],aliases,1)))
        self.assertTrue(list(alias_memory.scoped("挨个跑","","A",["A"],aliases,1)))
        aliases[0]["active"]=0
        self.assertFalse(list(alias_memory.scoped("挨个跑","","A",["A"],aliases,1)))

    def test_round_robin(self):
        import json
        with TestClient(app) as client:
            def send(number,text):
                body=dict(id=str(number),kind="text",time=number*1000,text=text)
                return client.post("/api/1/events",data={"payload":json.dumps(body)}).json()["result"]
            self.assertEqual(send(1,"不能一直霸占 CPU，跑一会就换别人")["status"],"pending")
            phrase="每个进程分到固定时间片，用完就回到队尾"
            self.assertEqual(send(2,phrase)["status"],"confirmed")
            send(2,phrase)
            events=client.get("/api/1/state").json()["events"]
            self.assertEqual(len(events),2)
            self.assertEqual(events[0]["result"]["backfill"],"2")
            self.assertEqual(events[0]["result"]["candidates"][0]["concept"],"Round Robin")
