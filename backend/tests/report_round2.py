import json
from pathlib import Path
from backend.tests.test_general_pipeline import General

if __name__=="__main__":
    probe=General("test_cache_backfill")
    try:
        probe.setUp()
        responses=[probe.send(index,text) for index,text in enumerate([
            "缓存","把很久不用的缓存条目踢掉","Cache eviction 是哪种机制？",
            "周末去公园野餐吧","FIFO"],1)]
        output={"mode":"LOCAL_FALLBACK","responses":responses,"after":probe.state()}
        Path("reports/local.json").write_text(json.dumps(output,ensure_ascii=False,indent=2),encoding="utf8")
    finally:
        probe.doCleanups()
