# 知锚 · KnowAnchor
在中文专业课讲解中检索英文教材，核查原文，保留不确定判断。

## 本地运行
准备 Python 3.11+ 和 Node.js 22.12+（含 npm）。Windows 在项目根目录执行两条命令，首次安装需联网。

    .\install.cmd
    .\start.cmd

打开 http://127.0.0.1:8765 ，接口文档见 /docs。关闭窗口或 Ctrl+C 退出。开发前端可另开终端运行 npm.cmd --prefix frontend run dev。网页依赖构建后的 frontend/dist，修改后重新构建。

## 体验路径
首启生成两页匿名自编英文 PDF。点击精读工作台的演示按钮逐句送入文本，服务端实时解析检索。第二句应待确认，30 秒内点击第三句，再回看第二句的更新依据，第四句没有对应。点候选切换原文。右侧仅首选项可能获确认，其他段落只供查阅。演示脚本不含预测值。示例教材不代表正式出版物。
课程管理可新建课程并上传文字 PDF。每个课程对应一份教材和一个授课上下文。输入已确认的术语建立当前章节进度后，课程记忆仅在该章生效，撤销只影响后续判断。课堂会话以浏览器标签页为单位。

课堂采集页可经许可录短音频、拍板书和标疑问。停止录音后才入队，单附件最多 50 MB。音频仅保存回放，转写服务预留引擎接口，当前手工输入文字。模拟断网暂停队列上传，恢复后自动补传，其他页面定时获取记录。已打开页面支持断线期间的采集，不保证离线冷启动。模拟开关不切断浏览器网络。默认仅回环地址，无账号鉴权，勿暴露公网。手机实机远程访问麦克风需要受信任 HTTPS。

## 模块与限制
- 自主设计 dynamic_aligner 使用前文和章节调整候选排序，回填检查最近两句、60 秒窗口及候选一致性，联合重排后重新核验证据。
- 自主设计 evidence_verifier 区分关系、来源、确认状态。依赖术语词表、原文特征、分差与疑问规则。分数不是概率，否定表达和陌生学科仍可能误判。
- 自主设计 alias_memory 依据课程、章节和启用状态限制修正影响。不会训练模型。
- 默认 LOCAL_FALLBACK 使用双语词表、BM25、稀疏词向量和启发式规则。可配置环境变量 KA_KEY 和 KA_EMBED 或 KA_LLM 为兼容服务的密钥与模型名，KA_URL 默认为 https://api.openai.com/v1 。配置后课堂文字或教材片段会发送至外部服务，须先获得许可。后端请求失败回退本地。顶部显示当前课程最后一条文字的运行模式，REMOTE_AI 表示最近一次对齐使用了模型或缓存向量。大文件宜分章，教材及查询向量缓存在 SQLite。
- 成熟组件包括 FastAPI、Pydantic、SQLite、PyMuPDF、HTTPX、openpyxl、React、Vite、PDF.js、WaveSurfer、Lucide 和 idb。发布前核查各依赖许可，尤其 PyMuPDF 的 AGPL 或商业授权。
- PDF.js 使用文件页序与段落框，书签优先，无书签时按标题规则估计。SQLite 以课程和事件编号去重，修订保留原始判断。未实现跨设备乱序回溯。附件与数据库位于 data/runtime，浏览器草稿位于 IndexedDB。

## 接口
GET/POST /api/courses 列出或上传课程。课程路径 /api/{cid} 下 GET /book 和 /state 返回教材与时间轴，POST /events 接收 multipart 的 payload JSON 和可选 file，POST /aliases 保存，DELETE /aliases/{aid} 撤销。GET /api/schema 返回结构，GET /api/benchmark 返回最近报告。

## 验证
在根目录执行以下命令。xlsx 首个工作表或 UTF-8 CSV 按 data/datasets/example.csv 填写，列为 id、text、status、page。编号唯一，状态为 confirmed、pending 或 unmatched，确认项须有正整数页码。

    .\.venv\Scripts\python -m unittest discover -s backend/tests
    .\.venv\Scripts\python scripts/check_anonymity.py
    .\.venv\Scripts\python scripts/xlsx_to_dataset.py data/datasets/example.csv data/datasets/dev.json
    .\.venv\Scripts\python -m backend.app.evaluation.benchmark data/datasets/dev.json

评测可追加对应 PDF 路径，默认自编教材。比较英文直搜、词表扩展 BM25、混合检索。逐行独立评测，状态准确率按全体样本计算，Hit@1 按标注页码的样本计算。多句回填另见单元测试。data/runtime/benchmark 下同名前缀的 JSON、CSV、Markdown 为最新结果。示例只用于冒烟验证，不能作为泛化数据。

匿名检查可追加项目外私有词表路径，每行一词。自动扫描不能识别所有姓名或简称，提交前人工检查文件、截图及媒体元数据，排除依赖、运行目录、构建缓存及未授权教材。

## 第二轮升级
保留原启动命令，升级先运行 install.cmd。可复制 .env.example 为 .env，建议同时配置向量模型与支持严格 JSON Schema 的对话模型。/api/health 默认本地，报告进程最近完成的判断模式，不探测网络。首次检索建立向量缓存。无模型时仅使用有限词表；仅配对话模型时跨语言召回能力仍有限。
五项权重依次用于融合语义分、上下文、章节、段落邻接和记忆。S_semantic 为原始余弦，S_fused 为与词法及记忆融合后的语义分。旧教材自动添加索引，重新上传可使用新版版面清洗。旧记忆缺失的时间以迁移时间补齐。
复制 .anonymity_banned.example.txt 为 .anonymity_banned.txt 并私下填写。默认缺失或为空即退出报错。提交材料需人工复核。
