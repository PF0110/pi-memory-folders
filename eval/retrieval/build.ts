import { createHash } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import type { MemoryFixture, PromptFixture, RetrievalDataset } from "./lib.js";

interface Project {
  name: string;
  code: string;
}

interface Category {
  slug: string;
  zhName: string;
  enName: string;
  zhTriggers: [string, string, string];
  enTriggers: [string, string, string];
  zhAlt: string;
  enAlt: string;
  zhQuestion: string;
  enQuestion: string;
}

const PROJECTS_DEV: Project[] = [
  { name: "harbor", code: "H1" },
  { name: "indigo", code: "I4" },
  { name: "juniper", code: "J2" },
  { name: "lumen", code: "L7" },
];

const PROJECTS_SEALED: Project[] = [
  { name: "kestrel", code: "K4" },
  { name: "atlas", code: "A7" },
  { name: "beacon", code: "B2" },
  { name: "cedar", code: "C9" },
  { name: "delta", code: "D3" },
  { name: "ember", code: "E5" },
  { name: "fjord", code: "F8" },
  { name: "grove", code: "G6" },
];

const CATEGORIES: Category[] = [
  {
    slug: "build",
    zhName: "构建命令",
    enName: "build command",
    zhTriggers: ["构建", "编译", "打包"],
    enTriggers: ["build", "compile", "bundle"],
    zhAlt: "编译或打包",
    enAlt: "build or compile",
    zhQuestion: "构建命令是什么",
    enQuestion: "build command",
  },
  {
    slug: "deploy",
    zhName: "部署上线",
    enName: "deployment",
    zhTriggers: ["部署", "上线", "切换"],
    enTriggers: ["deploy", "ship", "rollout"],
    zhAlt: "部署或上线",
    enAlt: "deploy or ship",
    zhQuestion: "部署流程是什么",
    enQuestion: "deployment process",
  },
  {
    slug: "test",
    zhName: "测试命令",
    enName: "test command",
    zhTriggers: ["测试", "单测", "跑测试"],
    enTriggers: ["test", "unit", "run"],
    zhAlt: "跑测试或单测",
    enAlt: "run tests",
    zhQuestion: "测试怎么跑",
    enQuestion: "test command",
  },
  {
    slug: "config",
    zhName: "配置文件",
    enName: "config file",
    zhTriggers: ["配置", "设置", "配置文件"],
    enTriggers: ["config", "settings", "file"],
    zhAlt: "改配置或找配置",
    enAlt: "change config",
    zhQuestion: "配置文件在哪",
    enQuestion: "config file location",
  },
  {
    slug: "database",
    zhName: "数据库",
    enName: "database",
    zhTriggers: ["数据库", "连接", "端口"],
    enTriggers: ["database", "connection", "port"],
    zhAlt: "连接数据库或查端口",
    enAlt: "connect to DB",
    zhQuestion: "数据库端口是多少",
    enQuestion: "database port",
  },
  {
    slug: "api",
    zhName: "接口约定",
    enName: "API contract",
    zhTriggers: ["接口", "API", "前缀"],
    enTriggers: ["api", "endpoint", "prefix"],
    zhAlt: "改接口或调接口",
    enAlt: "call the API",
    zhQuestion: "接口前缀是什么",
    enQuestion: "API prefix",
  },
  {
    slug: "auth",
    zhName: "登录鉴权",
    enName: "authentication",
    zhTriggers: ["鉴权", "登录", "认证"],
    enTriggers: ["auth", "login", "authentication"],
    zhAlt: "改登录或鉴权",
    enAlt: "change auth",
    zhQuestion: "登录用什么鉴权",
    enQuestion: "authentication method",
  },
  {
    slug: "cache",
    zhName: "缓存",
    enName: "cache",
    zhTriggers: ["缓存", "过期", "TTL"],
    enTriggers: ["cache", "expiry", "ttl"],
    zhAlt: "清缓存或改过期",
    enAlt: "clear cache",
    zhQuestion: "缓存过期时间",
    enQuestion: "cache TTL",
  },
  {
    slug: "queue",
    zhName: "消息队列",
    enName: "message queue",
    zhTriggers: ["队列", "消息", "异步"],
    enTriggers: ["queue", "message", "async"],
    zhAlt: "查队列或改异步",
    enAlt: "change queues",
    zhQuestion: "队列名字是什么",
    enQuestion: "queue name",
  },
  {
    slug: "cron",
    zhName: "定时任务",
    enName: "cron job",
    zhTriggers: ["定时", "任务", "调度"],
    enTriggers: ["cron", "schedule", "job"],
    zhAlt: "改定时或调度",
    enAlt: "change schedules",
    zhQuestion: "定时任务几点跑",
    enQuestion: "cron schedule",
  },
  {
    slug: "storage",
    zhName: "对象存储",
    enName: "object storage",
    zhTriggers: ["存储", "存储桶", "附件"],
    enTriggers: ["storage", "bucket", "attachment"],
    zhAlt: "处理附件或存储",
    enAlt: "handle attachments",
    zhQuestion: "附件存储桶叫什么",
    enQuestion: "storage bucket",
  },
  {
    slug: "upload",
    zhName: "上传限制",
    enName: "upload limit",
    zhTriggers: ["上传", "大小", "限制"],
    enTriggers: ["upload", "size", "limit"],
    zhAlt: "改上传或查限制",
    enAlt: "change uploads",
    zhQuestion: "上传大小上限",
    enQuestion: "upload size limit",
  },
  {
    slug: "error",
    zhName: "错误码",
    enName: "error codes",
    zhTriggers: ["错误", "错误码", "异常"],
    enTriggers: ["error", "code", "exception"],
    zhAlt: "排查错误或异常",
    enAlt: "debug errors",
    zhQuestion: "错误码有哪些",
    enQuestion: "error codes",
  },
  {
    slug: "logging",
    zhName: "日志",
    enName: "logging",
    zhTriggers: ["日志", "输出", "级别"],
    enTriggers: ["log", "logging", "level"],
    zhAlt: "查日志或改级别",
    enAlt: "check logs",
    zhQuestion: "日志级别是什么",
    enQuestion: "log level",
  },
  {
    slug: "metrics",
    zhName: "监控指标",
    enName: "metrics",
    zhTriggers: ["监控", "指标", "告警"],
    enTriggers: ["metrics", "monitor", "alert"],
    zhAlt: "看监控或配告警",
    enAlt: "view metrics",
    zhQuestion: "监控指标在哪",
    enQuestion: "metrics location",
  },
  {
    slug: "backup",
    zhName: "备份",
    enName: "backup",
    zhTriggers: ["备份", "恢复", "快照"],
    enTriggers: ["backup", "restore", "snapshot"],
    zhAlt: "备份或恢复数据",
    enAlt: "back up data",
    zhQuestion: "备份怎么恢复",
    enQuestion: "backup restore",
  },
  {
    slug: "migration",
    zhName: "数据迁移",
    enName: "data migration",
    zhTriggers: ["迁移", "升级", "表结构"],
    enTriggers: ["migration", "schema", "upgrade"],
    zhAlt: "做迁移或改表结构",
    enAlt: "run migrations",
    zhQuestion: "数据迁移怎么做",
    enQuestion: "migration steps",
  },
  {
    slug: "dependency",
    zhName: "依赖管理",
    enName: "dependency management",
    zhTriggers: ["依赖", "包管理", "版本"],
    enTriggers: ["dependency", "package", "version"],
    zhAlt: "装依赖或改版本",
    enAlt: "manage deps",
    zhQuestion: "包管理器用哪个",
    enQuestion: "package manager",
  },
  {
    slug: "release",
    zhName: "发版",
    enName: "release",
    zhTriggers: ["发版", "版本号", "标签"],
    enTriggers: ["release", "version", "tag"],
    zhAlt: "发版或打标签",
    enAlt: "release versions",
    zhQuestion: "发版命令是什么",
    enQuestion: "release command",
  },
  {
    slug: "security",
    zhName: "安全",
    enName: "security",
    zhTriggers: ["安全", "密钥", "加密"],
    enTriggers: ["security", "secret", "encryption"],
    zhAlt: "管密钥或加密",
    enAlt: "manage secrets",
    zhQuestion: "密钥怎么管理",
    enQuestion: "secret management",
  },
  {
    slug: "network",
    zhName: "网络代理",
    enName: "network proxy",
    zhTriggers: ["网络", "代理", "端口"],
    enTriggers: ["network", "proxy", "port"],
    zhAlt: "配网络或代理",
    enAlt: "configure proxy",
    zhQuestion: "网络代理怎么配",
    enQuestion: "network proxy",
  },
  {
    slug: "dns",
    zhName: "域名解析",
    enName: "DNS resolution",
    zhTriggers: ["域名", "DNS", "解析"],
    enTriggers: ["dns", "domain", "resolve"],
    zhAlt: "改域名或解析",
    enAlt: "change DNS",
    zhQuestion: "域名解析在哪",
    enQuestion: "DNS resolution",
  },
  {
    slug: "tls",
    zhName: "TLS 证书",
    enName: "TLS certificates",
    zhTriggers: ["证书", "TLS", "HTTPS"],
    enTriggers: ["tls", "certificate", "https"],
    zhAlt: "更新证书或 HTTPS",
    enAlt: "renew certs",
    zhQuestion: "证书怎么更新",
    enQuestion: "certificate renewal",
  },
  {
    slug: "container",
    zhName: "容器编排",
    enName: "containers",
    zhTriggers: ["容器", "Docker", "编排"],
    enTriggers: ["container", "docker", "compose"],
    zhAlt: "起容器或编排",
    enAlt: "run containers",
    zhQuestion: "本地怎么起容器",
    enQuestion: "local containers",
  },
  {
    slug: "ci",
    zhName: "流水线",
    enName: "CI pipeline",
    zhTriggers: ["流水线", "CI", "构建机"],
    enTriggers: ["ci", "pipeline", "runner"],
    zhAlt: "改流水线或构建机",
    enAlt: "change CI",
    zhQuestion: "CI runner 标签是什么",
    enQuestion: "CI runner label",
  },
  {
    slug: "lint",
    zhName: "代码检查",
    enName: "lint",
    zhTriggers: ["检查", "lint", "规则"],
    enTriggers: ["lint", "check", "rule"],
    zhAlt: "改 lint 或检查",
    enAlt: "change lint",
    zhQuestion: "lint 规则是什么",
    enQuestion: "lint rules",
  },
  {
    slug: "format",
    zhName: "格式化",
    enName: "formatter",
    zhTriggers: ["格式化", "行宽", "风格"],
    enTriggers: ["format", "formatter", "width"],
    zhAlt: "格式化或改行宽",
    enAlt: "format code",
    zhQuestion: "格式化行宽是多少",
    enQuestion: "formatter width",
  },
  {
    slug: "docs",
    zhName: "文档",
    enName: "docs",
    zhTriggers: ["文档", "说明", "手册"],
    enTriggers: ["docs", "documentation", "guide"],
    zhAlt: "查文档或写手册",
    enAlt: "read docs",
    zhQuestion: "文档在哪",
    enQuestion: "docs location",
  },
  {
    slug: "i18n",
    zhName: "国际化文案",
    enName: "i18n",
    zhTriggers: ["文案", "国际化", "翻译"],
    enTriggers: ["i18n", "translation", "locale"],
    zhAlt: "加文案或翻译",
    enAlt: "add copy",
    zhQuestion: "文案怎么加",
    enQuestion: "i18n setup",
  },
  {
    slug: "billing",
    zhName: "计费",
    enName: "billing",
    zhTriggers: ["计费", "账单", "价格"],
    enTriggers: ["billing", "price", "charge"],
    zhAlt: "查计费或账单",
    enAlt: "check billing",
    zhQuestion: "计费规则是什么",
    enQuestion: "billing rules",
  },
  {
    slug: "invoice",
    zhName: "发票",
    enName: "invoice",
    zhTriggers: ["发票", "开票", "税号"],
    enTriggers: ["invoice", "tax", "receipt"],
    zhAlt: "开发票或查税号",
    enAlt: "issue invoices",
    zhQuestion: "发票怎么开",
    enQuestion: "invoice flow",
  },
  {
    slug: "order",
    zhName: "订单",
    enName: "order",
    zhTriggers: ["订单", "下单", "状态"],
    enTriggers: ["order", "checkout", "status"],
    zhAlt: "查订单或下单",
    enAlt: "check orders",
    zhQuestion: "订单状态怎么查",
    enQuestion: "order status",
  },
  {
    slug: "inventory",
    zhName: "库存",
    enName: "inventory",
    zhTriggers: ["库存", "扣减", "仓库"],
    enTriggers: ["inventory", "stock", "warehouse"],
    zhAlt: "改库存或扣减",
    enAlt: "change stock",
    zhQuestion: "库存怎么扣减",
    enQuestion: "inventory deduction",
  },
  {
    slug: "shipping",
    zhName: "物流",
    enName: "shipping",
    zhTriggers: ["物流", "快递", "轨迹"],
    enTriggers: ["shipping", "logistics", "tracking"],
    zhAlt: "查物流或快递",
    enAlt: "track parcels",
    zhQuestion: "物流轨迹在哪",
    enQuestion: "shipping tracking",
  },
  {
    slug: "report",
    zhName: "报表",
    enName: "report",
    zhTriggers: ["报表", "导出", "统计"],
    enTriggers: ["report", "export", "stats"],
    zhAlt: "改报表或导出",
    enAlt: "export reports",
    zhQuestion: "报表怎么导出",
    enQuestion: "report export",
  },
  {
    slug: "notification",
    zhName: "通知",
    enName: "notification",
    zhTriggers: ["通知", "推送", "提醒"],
    enTriggers: ["notification", "push", "notice"],
    zhAlt: "发通知或推送",
    enAlt: "send notices",
    zhQuestion: "通知怎么发",
    enQuestion: "notification flow",
  },
  {
    slug: "search",
    zhName: "搜索",
    enName: "search",
    zhTriggers: ["搜索", "索引", "查询"],
    enTriggers: ["search", "index", "query"],
    zhAlt: "改搜索或索引",
    enAlt: "change search",
    zhQuestion: "搜索索引在哪",
    enQuestion: "search index",
  },
  {
    slug: "permission",
    zhName: "权限",
    enName: "permission",
    zhTriggers: ["权限", "角色", "访问"],
    enTriggers: ["permission", "role", "access"],
    zhAlt: "改权限或角色",
    enAlt: "change roles",
    zhQuestion: "权限怎么控制",
    enQuestion: "permission control",
  },
  {
    slug: "session",
    zhName: "会话",
    enName: "session",
    zhTriggers: ["会话", "登录态", "过期"],
    enTriggers: ["session", "cookie", "state"],
    zhAlt: "改会话或登录态",
    enAlt: "change sessions",
    zhQuestion: "会话怎么保持",
    enQuestion: "session persistence",
  },
  {
    slug: "token",
    zhName: "令牌",
    enName: "token",
    zhTriggers: ["令牌", "过期", "刷新"],
    enTriggers: ["token", "refresh", "expiry"],
    zhAlt: "刷新令牌或过期",
    enAlt: "refresh tokens",
    zhQuestion: "令牌怎么刷新",
    enQuestion: "token refresh",
  },
  {
    slug: "webhook",
    zhName: "回调",
    enName: "webhook",
    zhTriggers: ["回调", "webhook", "事件"],
    enTriggers: ["webhook", "callback", "event"],
    zhAlt: "改回调或事件",
    enAlt: "change callbacks",
    zhQuestion: "webhook 怎么验签",
    enQuestion: "webhook verification",
  },
  {
    slug: "email",
    zhName: "邮件",
    enName: "email",
    zhTriggers: ["邮件", "发送", "模板"],
    enTriggers: ["email", "mail", "template"],
    zhAlt: "发邮件或改模板",
    enAlt: "send email",
    zhQuestion: "邮件模板在哪",
    enQuestion: "email templates",
  },
  {
    slug: "sms",
    zhName: "短信",
    enName: "sms",
    zhTriggers: ["短信", "验证码", "发送"],
    enTriggers: ["sms", "code", "send"],
    zhAlt: "发短信或验证码",
    enAlt: "send SMS",
    zhQuestion: "短信验证码怎么发",
    enQuestion: "SMS codes",
  },
  {
    slug: "firmware",
    zhName: "固件",
    enName: "firmware",
    zhTriggers: ["固件", "烧录", "写入"],
    enTriggers: ["firmware", "flash", "write"],
    zhAlt: "烧录固件或刷写",
    enAlt: "flash firmware",
    zhQuestion: "固件怎么烧录",
    enQuestion: "firmware flashing",
  },
  {
    slug: "uart",
    zhName: "串口",
    enName: "uart",
    zhTriggers: ["串口", "UART", "波特率"],
    enTriggers: ["uart", "serial", "baud"],
    zhAlt: "配串口或波特率",
    enAlt: "configure UART",
    zhQuestion: "串口波特率是多少",
    enQuestion: "UART baud rate",
  },
  {
    slug: "gpio",
    zhName: "引脚",
    enName: "GPIO",
    zhTriggers: ["引脚", "GPIO", "电平"],
    enTriggers: ["gpio", "pin", "io"],
    zhAlt: "配引脚或电平",
    enAlt: "configure GPIO",
    zhQuestion: "GPIO 引脚怎么配",
    enQuestion: "GPIO pin setup",
  },
  {
    slug: "timer",
    zhName: "定时器",
    enName: "timer",
    zhTriggers: ["定时器", "中断", "计数"],
    enTriggers: ["timer", "interrupt", "count"],
    zhAlt: "配定时器或中断",
    enAlt: "configure timers",
    zhQuestion: "定时器中断怎么配",
    enQuestion: "timer interrupt setup",
  },
  {
    slug: "power",
    zhName: "功耗",
    enName: "power",
    zhTriggers: ["功耗", "电源", "休眠"],
    enTriggers: ["power", "sleep", "current"],
    zhAlt: "测功耗或休眠",
    enAlt: "measure power",
    zhQuestion: "功耗怎么测",
    enQuestion: "power measurement",
  },
  {
    slug: "sensor",
    zhName: "传感器",
    enName: "sensor",
    zhTriggers: ["传感器", "采样", "校准"],
    enTriggers: ["sensor", "sample", "calibrate"],
    zhAlt: "读传感器或校准",
    enAlt: "calibrate sensors",
    zhQuestion: "传感器怎么校准",
    enQuestion: "sensor calibration",
  },
  {
    slug: "display",
    zhName: "显示",
    enName: "display",
    zhTriggers: ["显示", "屏幕", "刷新率"],
    enTriggers: ["display", "screen", "mode"],
    zhAlt: "改显示或屏幕",
    enAlt: "change display",
    zhQuestion: "屏幕刷新率是多少",
    enQuestion: "display mode",
  },
];

const NO_MATCH_PROMPTS = [
  "今天天气怎么样？",
  "What's the weather like today?",
  "红烧肉怎么做？",
  "How do I cook braised pork?",
  "世界杯冠军是谁？",
  "Who won the World Cup?",
  "推荐一部好看的电影",
  "Recommend a good movie",
  "明天适合去爬山吗？",
  "Is tomorrow good for hiking?",
  "感冒了应该多喝水吗？",
  "Should I drink more water with a cold?",
  "怎么养绿萝？",
  "How do I care for a pothos plant?",
  "猫为什么喜欢纸箱？",
  "Why do cats like cardboard boxes?",
  "贝多芬最有名的交响曲是哪部？",
  "Which Beethoven symphony is most famous?",
  "一加一等于几？",
  "What is one plus one?",
  "长城有多长？",
  "How long is the Great Wall?",
  "如何提高睡眠质量？",
  "How can I sleep better?",
  "咖啡和茶哪个更提神？",
  "Which is more stimulating, coffee or tea?",
  "周末去哪里玩比较好？",
  "Where should I go this weekend?",
  "怎么做番茄炒蛋？",
  "How do I make scrambled eggs with tomatoes?",
  "马拉松一般多少公里？",
  "How long is a marathon?",
  "月亮为什么有阴晴圆缺？",
  "Why does the moon have phases?",
  "学吉他先练什么？",
  "What should I practice first on guitar?",
  "北京有哪些著名景点？",
  "What are famous attractions in Beijing?",
  "怎么挑选西瓜？",
  "How do I pick a good watermelon?",
  "足球比赛几个人上场？",
  "How many players are on a soccer team?",
  "晚饭吃什么好？",
  "What should I eat for dinner?",
  "怎样去除衣服上的油渍？",
  "How do I remove oil stains from clothes?",
  "海豚是哺乳动物吗？",
  "Are dolphins mammals?",
  "怎么练习写作？",
  "How can I practice writing?",
  "爵士乐起源于哪里？",
  "Where did jazz originate?",
  "鸡蛋煮几分钟能熟？",
  "How long does it take to boil an egg?",
  "怎样缓解眼睛疲劳？",
  "How do I relieve eye strain?",
  "地球到太阳有多远？",
  "How far is Earth from the Sun?",
  "怎么整理房间？",
  "How should I organize my room?",
  "茶道有什么讲究？",
  "What are the customs of tea ceremony?",
  "为什么天空是蓝色的？",
  "Why is the sky blue?",
  "怎样学会游泳？",
  "How do I learn to swim?",
  "柠檬水怎么做？",
  "How do I make lemonade?",
  "哪个季节最适合旅行？",
  "Which season is best for travel?",
  "如何保存新鲜蔬菜？",
  "How do I store fresh vegetables?",
  "钢琴有多少个琴键？",
  "How many keys does a piano have?",
  "为什么飞机能飞？",
  "Why can airplanes fly?",
  "怎么挑选跑鞋？",
  "How do I choose running shoes?",
  "咖啡豆怎么保存？",
  "How should I store coffee beans?",
  "足球越位是什么意思？",
  "What does offside mean in soccer?",
  "怎样泡一杯好茶？",
  "How do I brew a good cup of tea?",
  "彩虹是怎么形成的？",
  "How is a rainbow formed?",
  "怎么练习英语口语？",
  "How can I practice spoken English?",
  "哪种水果维生素 C 高？",
  "Which fruit is high in vitamin C?",
  "为什么冬天会下雪？",
  "Why does it snow in winter?",
  "如何选择适合自己的书？",
  "How do I choose a book that suits me?",
  "古典音乐入门听什么？",
  "What classical music is good for beginners?",
  "怎么给植物浇水？",
  "How often should I water plants?",
  "鲸鱼有多大？",
  "How big can whales get?",
  "怎样减少屏幕使用时间？",
  "How can I reduce screen time?",
  "蛋炒饭怎么做？",
  "How do I make egg fried rice?",
  "为什么海水是咸的？",
  "Why is seawater salty?",
  "怎么提高专注力？",
  "How can I improve focus?",
  "蝴蝶是怎么变成的？",
  "How does a butterfly form?",
  "足球和篮球哪个更累？",
  "Which is more tiring, soccer or basketball?",
  "怎样挑选好咖啡？",
  "How do I choose good coffee?",
  "为什么会有四季？",
  "Why do we have four seasons?",
  "怎么缓解肩颈酸痛？",
  "How do I relieve neck and shoulder pain?",
  "世界上最高的山是哪座？",
  "What is the tallest mountain in the world?",
  "如何养成早起习惯？",
  "How do I build a habit of waking up early?",
  "番茄是水果还是蔬菜？",
  "Is a tomato a fruit or a vegetable?",
  "怎么烤面包？",
  "How do I bake bread?",
  "为什么猫会呼噜？",
  "Why do cats purr?",
  "哪种运动适合久坐的人？",
  "What exercise is good for sedentary people?",
  "如何挑选旅行背包？",
  "How do I choose a travel backpack?",
  "海水为什么是蓝色的？",
  "Why is the ocean blue?",
  "怎么泡咖啡最香？",
  "How do I brew the best coffee?",
];

function hashInt(value: string): number {
  const digest = createHash("sha256").update(value).digest();
  return digest.readUInt32BE(0);
}

function languageFor(key: string): "zh" | "en" {
  return hashInt(`${key}:lang`) % 2 === 0 ? "zh" : "en";
}

function isWeak(key: string): boolean {
  return hashInt(`${key}:weak`) % 5 === 0;
}

function isLongBody(key: string): boolean {
  return hashInt(`${key}:long`) % 7 === 0;
}

function valueFor(project: Project, category: Category, key: string): string {
  const number = 100 + (hashInt(`${key}:value`) % 900);
  return `${project.code}-${category.slug}-${number}`;
}

function buildDataset(
  name: string,
  projects: Project[],
  categories: Category[],
  multiCount: number,
  noMatchCount: number,
): RetrievalDataset {
  const memories: MemoryFixture[] = [];
  const prompts: PromptFixture[] = [];
  let promptIndex = 0;
  const nextId = () => `p${String((promptIndex += 1)).padStart(4, "0")}`;

  for (const project of projects) {
    for (const category of categories) {
      const key = `${name}:${project.name}:${category.slug}`;
      const lang = languageFor(key);
      const weak = isWeak(key);
      const longBody = isLongBody(key);
      const file = `${project.name}-${category.slug}.md`;
      const value = valueFor(project, category, key);
      const nameValue = weak
        ? lang === "zh"
          ? `${project.name} 记录 ${hashInt(`${key}:num`) % 1000}`
          : `${project.name} notes ${hashInt(`${key}:num`) % 1000}`
        : lang === "zh"
          ? `${project.name} ${category.zhName}`
          : `${project.name} ${category.enName}`;
      const description = weak
        ? lang === "zh"
          ? "项目记录；需要时读"
          : "Project notes; read when needed"
        : lang === "zh"
          ? `${project.name} ${category.zhName}（${category.zhTriggers[0]}、${category.zhTriggers[1]}）；需要${category.zhAlt}时读`
          : `${project.name} ${category.enName} (${category.enTriggers[0]}, ${category.enTriggers[1]}); read when you ${category.enAlt}`;
      const fact =
        lang === "zh"
          ? `记录：${project.name} 的${category.zhName}对应值是 ${value}，涉及${category.zhTriggers.join("、")}。`
          : `Note: ${project.name} ${category.enName} is ${value}; used for ${category.enTriggers.join(", ")}.`;
      const filler =
        lang === "zh"
          ? "这是一段拷贝来的背景文字，不包含任何关键词。"
          : "Background text copied from an old page without useful keywords. ";
      const body = longBody ? `${filler}${filler}${filler}${fact}` : fact;
      memories.push({ file, name: nameValue, description, body });

      const tags = weak ? ["weak-desc"] : [];
      if (longBody) tags.push("long-body");
      const topicPrompt =
        lang === "zh"
          ? `${project.name} 的${category.zhQuestion}`
          : `What is the ${project.name} ${category.enQuestion}?`;
      prompts.push({ id: nextId(), prompt: topicPrompt, expect: [file], tags: [...tags, "topic"] });
      const altPrompt =
        lang === "zh"
          ? `How do I ${category.enAlt} for ${project.name}?`
          : `${project.name} 怎么${category.zhAlt}？`;
      prompts.push({
        id: nextId(),
        prompt: altPrompt,
        expect: [file],
        tags: [...tags, "paraphrase", "crosslang"],
      });
      const bodyPrompt =
        lang === "zh" ? `哪条记忆记录了 ${value}？` : `Which memory records the value ${value}?`;
      prompts.push({ id: nextId(), prompt: bodyPrompt, expect: [file], tags: [...tags, "body"] });
    }
  }

  for (let i = 0; i < multiCount; i += 1) {
    const category = categories[i % categories.length]!;
    const first = projects[i % projects.length]!;
    const second = projects[(i + 1) % projects.length]!;
    const prompt =
      i % 2 === 0
        ? `比较 ${first.name} 和 ${second.name} 的${category.zhName}`
        : `Compare the ${category.enName} for ${first.name} and ${second.name}`;
    prompts.push({
      id: nextId(),
      prompt,
      expect: [`${first.name}-${category.slug}.md`, `${second.name}-${category.slug}.md`],
      tags: ["multi"],
    });
  }

  for (let i = 0; i < noMatchCount; i += 1) {
    prompts.push({
      id: nextId(),
      prompt: NO_MATCH_PROMPTS[i % NO_MATCH_PROMPTS.length]!,
      expect: [],
      tags: ["no-match"],
    });
  }

  return { name, version: 1, memories, prompts };
}

const here = dirname(fileURLToPath(import.meta.url));
const dev = buildDataset("dev", PROJECTS_DEV, CATEGORIES.slice(0, 40), 10, 30);
const sealed = buildDataset("sealed", PROJECTS_SEALED, CATEGORIES, 40, 80);

for (const [dir, dataset] of [
  ["dev", dev],
  ["sealed", sealed],
] as const) {
  const target = join(here, dir, "dataset.json");
  mkdirSync(dirname(target), { recursive: true });
  const json = `${JSON.stringify(dataset, null, 2)}\n`;
  writeFileSync(target, json, "utf-8");
  const hash = createHash("sha256").update(json).digest("hex");
  console.log(
    `${dataset.name}: ${dataset.memories.length} memories, ${dataset.prompts.length} prompts, sha256=${hash}`,
  );
}
