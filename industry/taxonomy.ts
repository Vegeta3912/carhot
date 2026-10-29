// 这个行业的分类体系：类别、标签词表、公司（主体）名录，以及防止张冠李戴的身份词典。
// 模型按这里的词表打标签，主题页（topics.json）按标签归类，筛选栏按类别分组。
// 换行业时：类别的 key 会出现在网址里（/all?category=…），上线后就不要再改；标签和名录可以随时增减。

/**
 * 网页上的类别（筛选栏、卡片角标、RSS 分类订阅）。key 是网址和接口里的身份，上线后不要改。
 * section 是日报里的分节标题（几个类别可以共用一节，按这里的顺序排）；guide 告诉结构抽取模型这一类收什么、
 * 和相邻类别的边界在哪（总的归类原则写在 prompts/structure.md 里）。
 * commentary 标出评论类（评测、观点）：日报写过的事又有评论类的后续报道，只占一行快讯（报道它的信源够多时除外）。
 * 没归上类的资料在日报里放进第一个 key 为 industry 的类别所在的节（没有就放最后一节）。
 * tagColor 是飞书推送卡片里跟在标题后面的这一类小标签的颜色（飞书 text_tag 的颜色名）。
 * feedLabel 是分类 RSS 标题里的名字（不写就用 label）。公开接口、RSS 和 MCP 里要把一类并进另一类发布，写在站点设置里（site/site.ts 的 PUBLIC_CATEGORIES）。
 */
export const CATEGORIES = [
  { key: "new-models", tagColor: "indigo", label: "新车", feedLabel: "新车", section: "新车发布/上市", guide: "新车、改款、年度款的发布、首发、预售、上市与价格配置变化，以及车展上的首发与实车亮相。只公布计划、谍照或官图不构成发布；已上市车型的 OTA、功能升级归技术。" },
  { key: "tech", tagColor: "turquoise", label: "技术", feedLabel: "汽车技术", section: "技术发布/更新", guide: "可感知的技术与产品能力发布更新：智能驾驶、智能座舱、三电、底盘、平台与电子电气架构、OTA、零部件与工程组件。新车本身的发布归新车，发布会顺带提到的技术亮点仍随发布会归新车。" },
  { key: "industry", tagColor: "orange", label: "行业", feedLabel: "行业动态", section: "行业动态", guide: "已发生的公司经营、销量与财报、融资并购、人事、合作、诉讼、政策、真实事故与召回调查进展。新闻由当事人发帖、带有态度，也不因此变成观点。" },
  { key: "research", tagColor: "violet", label: "研究", feedLabel: "研究", section: "研究", guide: "以新研究方法、实验设计与发现为核心的论文、技术报告、新测试方法或研究数据集。第三方机构的碰撞、续航等测试归评测。" },
  { key: "review", tagColor: "green", label: "评测", section: "评测与观点", guide: "读者可以跟着判断和使用的评测方法、用车方法、购车建议、保养实践与技术讲解。重点是可复用的做法；单纯的功能发布归技术，只有态度和预测而无做法归观点。", commentary: true },
  { key: "opinion", tagColor: "purple", label: "观点", section: "评测与观点", guide: "重点是作者的解释、判断、主张、预测、评论或访谈观点。讨论市场不自动归行业，作者是名人不自动归观点。", commentary: true },
] as const satisfies ReadonlyArray<{ key: string; tagColor: string; label: string; feedLabel?: string; section: string; guide: string; commentary?: true }>;

/**
 * 这个行业最受关注的一类发布（汽车行业是新车型）：日报报头的“N 款新车”、改分类后修订已出的报告都按它数。
 * category 是类别，tag 是标签，两者都对上才算；unit 接在数字后面。
 * 没有这样一类的行业设成 null，报头就不显示这个数。
 */
export const RELEASE: { category: string; tag: string; unit: string } | null = { category: "new-models", tag: "新车发布", unit: "款新车" };

/** 周报月报的总述可以直接写、不必在报道里找到出处的行业通用词（小写）。站名会自动算进去。 */
export const PLAIN_TERMS: readonly string[] = ["ev", "bev", "phev", "hev", "noa", "ota", "adas", "aeb", "suv", "mpv", "ceo", "ipo", "bms", "soc", "nvh", "cltc", "wltp", "epa", "800v", "ctb", "ctc", "sic"];

/**
 * 内容理解一步给每篇资料判的“内容类型”（写在 prompts/content-understanding.md 里，改了类型要同步改那份提示词）。
 * 评分提示词（prompts/selection-score.md）按类型给五个维度不同的权重。
 */
export const ITEM_TYPES = ["new_car_launch", "tech_launch", "usage_guide", "research_report", "industry_event", "opinion_analysis", "review_explainer"] as const;

// ── 标签词表 ────────────────────────────────────────────────────────────────────────────

/** 每篇资料的第一个标签必须是这些“分类标签”之一。 */
export const CATEGORY_TAGS = [
  "新车发布", "技术/功能", "研究/报告", "开源/标准", "用车/实践", "现象/趋势", "大佬观点", "评测/基准", "安全/事故", "行业动态", "政策/监管",
  "非汽车/泛科技", "其他",
] as const;

/** 可选的主题标签。 */
export const TOPIC_TAGS = [
  "智能驾驶", "智能座舱", "电动化", "混动", "底盘操控", "车身安全", "车联网/OTA", "Robotaxi", "补能网络", "供应链", "出海", "测试/法规", "机器人",
] as const;

/** 可选的实体标签（公司、机构、平台）。 */
export const ENTITY_TAGS = ["比亚迪", "特斯拉", "蔚来", "小鹏", "理想", "小米汽车", "华为", "极氪", "零跑", "大众", "丰田", "宝马", "奔驰", "上汽", "吉利", "长安", "奇瑞", "长城", "广汽", "宁德时代", "英伟达", "Waymo", "通用", "福特", "现代", "博世", "大陆集团", "采埃孚", "麦格纳", "电装", "LG新能源", "松下", "高通"] as const;

/** 模型常写的近义词，统一成词表里的写法。 */
export const TAG_SYNONYMS: Readonly<Record<string, string>> = {
  新车: "新车发布", 上市: "新车发布", 发布: "新车发布", 预售: "新车发布", 首发: "新车发布", 车展: "新车发布", 改款: "新车发布", 年度款: "新车发布", 亮相: "新车发布",
  技术: "技术/功能", 功能: "技术/功能", 产品: "技术/功能", 升级: "技术/功能",
  论文: "研究/报告", 研究: "研究/报告", 报告: "研究/报告", paper: "研究/报告", 白皮书: "研究/报告", 技术报告: "研究/报告",
  开源: "开源/标准", 标准: "开源/标准", 国标: "政策/监管", 行标: "政策/监管",
  用车: "用车/实践", 技巧: "用车/实践", 保养: "用车/实践", 实践: "用车/实践", 教程: "用车/实践", 指南: "用车/实践", 购车: "用车/实践",
  趋势: "现象/趋势", 现象: "现象/趋势",
  观点: "大佬观点", 评论: "大佬观点", 访谈: "大佬观点", 大佬: "大佬观点",
  评测: "评测/基准", 测试: "评测/基准", 跑分: "评测/基准", 碰撞: "评测/基准", 冬测: "评测/基准", 夏测: "评测/基准", 拆解: "评测/基准", 对比测试: "评测/基准",
  安全: "安全/事故", 事故: "安全/事故", 召回: "安全/事故", 起火: "安全/事故", 失控: "安全/事故", 致死: "安全/事故",
  行业: "行业动态", 动态: "行业动态", 销量: "行业动态", 财报: "行业动态", 业绩: "行业动态", 交付: "行业动态", 产量: "行业动态", 批发: "行业动态", 零售: "行业动态",
  融资: "行业动态", 收购: "行业动态", 并购: "行业动态", 投资: "行业动态", 合作: "行业动态", 人事: "行业动态", 裁员: "行业动态", 诉讼: "行业动态", 价格战: "行业动态", 停产: "行业动态", 倒闭: "行业动态", 破产: "行业动态", 营收: "行业动态", 利润: "行业动态", 亏损: "行业动态",
  政策: "政策/监管", 监管: "政策/监管", 法规: "政策/监管", 准入: "政策/监管", 补贴: "政策/监管", 购置税: "政策/监管", 双积分: "政策/监管", 排放: "政策/监管", 路权: "政策/监管",
  智驾: "智能驾驶", 辅助驾驶: "智能驾驶", 自动驾驶: "智能驾驶", NOA: "智能驾驶", 城市NOA: "智能驾驶", 端到端: "智能驾驶", 激光雷达: "智能驾驶", 智驾芯片: "智能驾驶", 智驾方案: "智能驾驶",
  座舱: "智能座舱", 车机: "智能座舱", 语音交互: "智能座舱", HUD: "智能座舱", 座舱芯片: "智能座舱",
  电池: "电动化", 三电: "电动化", 电驱: "电动化", 电控: "电动化", 续航: "电动化", 固态电池: "电动化", 半固态电池: "电动化", 钠电池: "电动化", "800V": "电动化", 高压平台: "电动化", 电耗: "电动化", 快充技术: "补能网络",
  混动: "混动", 增程: "混动", 增程式: "混动", 插混: "混动", PHEV: "混动", DMI: "混动",
  底盘: "底盘操控", 操控: "底盘操控", 悬架: "底盘操控", 转向: "底盘操控", 制动: "底盘操控", 空气悬架: "底盘操控", 线控底盘: "底盘操控",
  车身: "车身安全", 碰撞安全: "车身安全", 被动安全: "车身安全", 结构强度: "车身安全", 高强度钢: "车身安全",
  V2X: "车联网/OTA", 车联网: "车联网/OTA", 软件定义汽车: "车联网/OTA", SDV: "车联网/OTA", OTA升级: "车联网/OTA",
  Robotaxi: "Robotaxi", 自动驾驶出租车: "Robotaxi",
  充电: "补能网络", 超充: "补能网络", 换电: "补能网络", 充电桩: "补能网络", 补能: "补能网络",
  供应链: "供应链", 芯片: "供应链", 零部件: "供应链", 原材料: "供应链", 锂价: "供应链", 碳酸锂: "供应链",
  出海: "出海", 出口: "出海", 全球化: "出海", 海外市场: "出海", 建厂: "出海",
  "C-NCAP": "测试/法规", "E-NCAP": "测试/法规", 中保研: "测试/法规", "C-IASI": "测试/法规",
  人形机器人: "机器人", 具身智能: "机器人",
  非汽车: "非汽车/泛科技", 泛科技: "非汽车/泛科技",
};

// ── 公司与主体 ──────────────────────────────────────────────────────────────────────────

/**
 * 公司主题：id → 显示名、卡片上显示的标签（null 表示只用 entity:<id> 归类）、别名。
 * aliases 给结构抽取模型看；orgNames 是这家公司发消息时开头用的组织名（公司、实验室、团队），
 * 在它自己的主题页上读者知道说的是谁，可以省去；otherNames 是公司的其他称呼（官方账号名、子品牌）。
 * 所有这些名字都用来认出说的是哪家公司，比如把事实的主体对到发布方。
 */
export const ENTITIES: Record<string, { name: string; displayTag: string | null; aliases: string[]; orgNames?: string[]; otherNames?: string[] }> = {
  byd: { name: "比亚迪", displayTag: "比亚迪", aliases: ["比亚迪", "BYD"], orgNames: ["比亚迪", "比亚迪汽车", "BYD Auto"], otherNames: ["腾势", "方程豹", "仰望"] },
  tesla: { name: "特斯拉", displayTag: "特斯拉", aliases: ["Tesla", "特斯拉"], orgNames: ["Tesla", "特斯拉"] },
  nio: { name: "蔚来", displayTag: "蔚来", aliases: ["蔚来", "NIO", "蔚来汽车"], orgNames: ["蔚来", "NIO"], otherNames: ["乐道", "firefly"] },
  xpeng: { name: "小鹏", displayTag: "小鹏", aliases: ["小鹏", "XPeng", "小鹏汽车"], orgNames: ["小鹏汽车", "XPeng"], otherNames: ["MONA", "小鹏汇天"] },
  "li-auto": { name: "理想", displayTag: "理想", aliases: ["理想", "理想汽车", "Li Auto"], orgNames: ["理想汽车", "Li Auto"] },
  "xiaomi-auto": { name: "小米汽车", displayTag: "小米汽车", aliases: ["小米", "小米汽车", "Xiaomi", "Xiaomi EV"], orgNames: ["小米", "小米汽车", "Xiaomi"] },
  "huawei-auto": { name: "华为", displayTag: "华为", aliases: ["华为", "Huawei", "鸿蒙智行", "问界", "AITO"], orgNames: ["华为", "Huawei", "华为智能汽车解决方案"], otherNames: ["享界", "智界", "尊界", "引望"] },
  zeekr: { name: "极氪", displayTag: "极氪", aliases: ["极氪", "Zeekr", "ZEEKR"], orgNames: ["极氪", "Zeekr"] },
  leapmotor: { name: "零跑", displayTag: "零跑", aliases: ["零跑", "零跑汽车", "Leapmotor"], orgNames: ["零跑汽车", "Leapmotor"] },
  volkswagen: { name: "大众", displayTag: "大众", aliases: ["大众", "Volkswagen", "VW", "大众汽车"], orgNames: ["大众汽车集团", "Volkswagen Group", "大众汽车"] },
  toyota: { name: "丰田", displayTag: "丰田", aliases: ["丰田", "Toyota"], orgNames: ["丰田汽车", "Toyota"] },
  bmw: { name: "宝马", displayTag: "宝马", aliases: ["宝马", "BMW", "宝马集团"], orgNames: ["宝马集团", "BMW Group"] },
  mercedes: { name: "奔驰", displayTag: "奔驰", aliases: ["奔驰", "Mercedes-Benz", "Mercedes", "梅赛德斯"], orgNames: ["梅赛德斯-奔驰", "Mercedes-Benz"] },
  geely: { name: "吉利", displayTag: "吉利", aliases: ["吉利", "Geely", "吉利汽车", "吉利集团"], orgNames: ["吉利汽车", "Geely", "吉利集团"], otherNames: ["领克", "吉利银河", "银河", "路特斯", "smart"] },
  changan: { name: "长安", displayTag: "长安", aliases: ["长安", "长安汽车", "Changan"], orgNames: ["长安汽车", "Changan"], otherNames: ["深蓝", "启源", "阿维塔"] },
  chery: { name: "奇瑞", displayTag: "奇瑞", aliases: ["奇瑞", "Chery", "奇瑞汽车"], orgNames: ["奇瑞汽车", "Chery"], otherNames: ["星途", "捷途", "iCAR"] },
  "great-wall": { name: "长城", displayTag: "长城", aliases: ["长城", "长城汽车", "GWM"], orgNames: ["长城汽车", "GWM"], otherNames: ["哈弗", "坦克", "魏牌", "欧拉"] },
  saic: { name: "上汽", displayTag: "上汽", aliases: ["上汽", "上汽集团", "SAIC"], orgNames: ["上汽集团", "SAIC"], otherNames: ["荣威", "名爵", "MG", "五菱", "宝骏", "智己"] },
  gac: { name: "广汽", displayTag: "广汽", aliases: ["广汽", "广汽集团", "GAC"], orgNames: ["广汽集团", "GAC"], otherNames: ["埃安", "传祺", "昊铂"] },
  dongfeng: { name: "东风", displayTag: null, aliases: ["东风", "东风汽车", "Dongfeng"], orgNames: ["东风汽车", "Dongfeng"], otherNames: ["岚图", "猛士", "风神"] },
  faw: { name: "一汽", displayTag: null, aliases: ["一汽", "中国一汽", "FAW"], orgNames: ["中国一汽", "FAW"], otherNames: ["红旗", "奔腾", "解放"] },
  hozon: { name: "哪吒", displayTag: null, aliases: ["哪吒", "哪吒汽车", "Neta", "合众"], orgNames: ["哪吒汽车", "合众新能源", "Neta"] },
  catl: { name: "宁德时代", displayTag: "宁德时代", aliases: ["宁德时代", "CATL"], orgNames: ["宁德时代", "CATL"] },
  nvidia: { name: "英伟达", displayTag: "英伟达", aliases: ["英伟达", "NVIDIA", "Nvidia"], orgNames: ["NVIDIA", "英伟达"] },
  waymo: { name: "Waymo", displayTag: "Waymo", aliases: ["Waymo"], orgNames: ["Waymo"] },
  gm: { name: "通用", displayTag: "通用", aliases: ["通用", "通用汽车", "GM", "General Motors"], orgNames: ["通用汽车", "General Motors"] },
  ford: { name: "福特", displayTag: "福特", aliases: ["福特", "Ford"], orgNames: ["Ford", "福特汽车"] },
  hyundai: { name: "现代", displayTag: "现代", aliases: ["现代", "Hyundai", "起亚", "Kia"], orgNames: ["现代汽车", "Hyundai", "起亚", "Kia"] },
  horizon: { name: "地平线", displayTag: null, aliases: ["地平线", "Horizon Robotics"], orgNames: ["地平线", "Horizon Robotics"] },
  momenta: { name: "Momenta", displayTag: null, aliases: ["Momenta"], orgNames: ["Momenta"] },
  rivian: { name: "Rivian", displayTag: null, aliases: ["Rivian"], orgNames: ["Rivian"] },
  lucid: { name: "Lucid", displayTag: null, aliases: ["Lucid", "Lucid Motors"], orgNames: ["Lucid", "Lucid Motors"] },
  stellantis: { name: "Stellantis", displayTag: null, aliases: ["Stellantis", "斯特兰蒂斯"], orgNames: ["Stellantis"] },

  // ── 零部件与供应链 ────────────────────────────────────────────────────────────────────
  // 一级供应商（Tier 1）
  bosch: { name: "博世", displayTag: "博世", aliases: ["博世", "Bosch", "Robert Bosch"], orgNames: ["博世", "Bosch", "博世集团"], otherNames: ["博世中国"] },
  continental: { name: "大陆集团", displayTag: "大陆集团", aliases: ["大陆集团", "Continental", "马牌"], orgNames: ["大陆集团", "Continental", "Continental AG"], otherNames: ["马牌轮胎"] },
  zf: { name: "采埃孚", displayTag: "采埃孚", aliases: ["采埃孚", "ZF", "ZF Friedrichshafen"], orgNames: ["采埃孚", "ZF"] },
  magna: { name: "麦格纳", displayTag: "麦格纳", aliases: ["麦格纳", "Magna", "Magna International"], orgNames: ["麦格纳", "Magna"] },
  denso: { name: "电装", displayTag: "电装", aliases: ["电装", "Denso"], orgNames: ["电装", "Denso"] },
  aisin: { name: "爱信", displayTag: null, aliases: ["爱信", "Aisin"], orgNames: ["爱信", "Aisin"] },
  valeo: { name: "法雷奥", displayTag: null, aliases: ["法雷奥", "Valeo"], orgNames: ["法雷奥", "Valeo"] },
  aptiv: { name: "安波福", displayTag: null, aliases: ["安波福", "Aptiv"], orgNames: ["安波福", "Aptiv"] },
  forvia: { name: "佛瑞亚", displayTag: null, aliases: ["佛瑞亚", "Forvia", "Faurecia", "Hella", "海拉"], orgNames: ["佛瑞亚", "Forvia"], otherNames: ["海拉", "Hella"] },
  mobis: { name: "现代摩比斯", displayTag: null, aliases: ["摩比斯", "Mobis", "Hyundai Mobis"], orgNames: ["现代摩比斯", "Hyundai Mobis"] },

  // 动力电池
  "lg-energy": { name: "LG新能源", displayTag: "LG新能源", aliases: ["LG新能源", "LG Energy Solution", "LG에너지솔루션"], orgNames: ["LG新能源", "LG Energy Solution"] },
  panasonic: { name: "松下", displayTag: "松下", aliases: ["松下", "Panasonic", "Panasonic Energy"], orgNames: ["松下", "Panasonic", "松下能源"] },
  "samsung-sdi": { name: "三星SDI", displayTag: null, aliases: ["三星SDI", "Samsung SDI"], orgNames: ["三星SDI", "Samsung SDI"] },
  "sk-on": { name: "SK On", displayTag: null, aliases: ["SK On", "SK온"], orgNames: ["SK On"] },
  eve: { name: "亿纬锂能", displayTag: null, aliases: ["亿纬锂能", "EVE Energy"], orgNames: ["亿纬锂能", "EVE Energy"] },
  calb: { name: "中创新航", displayTag: null, aliases: ["中创新航", "CALB"], orgNames: ["中创新航", "CALB"] },

  // 芯片与感知
  nxp: { name: "恩智浦", displayTag: null, aliases: ["恩智浦", "NXP"], orgNames: ["恩智浦", "NXP"] },
  infineon: { name: "英飞凌", displayTag: null, aliases: ["英飞凌", "Infineon"], orgNames: ["英飞凌", "Infineon"] },
  qualcomm: { name: "高通", displayTag: "高通", aliases: ["高通", "Qualcomm", "骁龙", "Snapdragon"], orgNames: ["高通", "Qualcomm"], otherNames: ["骁龙数字底盘"] },
  mobileye: { name: "Mobileye", displayTag: null, aliases: ["Mobileye", "Mobileye EyeQ"], orgNames: ["Mobileye"] },
  hesai: { name: "禾赛", displayTag: null, aliases: ["禾赛", "Hesai", "禾赛科技"], orgNames: ["禾赛科技", "Hesai"] },
  robosense: { name: "速腾聚创", displayTag: null, aliases: ["速腾聚创", "RoboSense"], orgNames: ["速腾聚创", "RoboSense"] },
};

/**
 * 身份词典：摘要和标题里出现的公司，必须在原文里也出现过，否则退回原标题、丢掉摘要（防止模型张冠李戴）。
 * 行业没有这个问题时可以留空数组。
 */
export const IDENTITY_LEXICON: ReadonlyArray<{ id: string; name: string; patterns: RegExp[] }> = [
  { id: "byd", name: "比亚迪", patterns: [/byd|比亚迪/i] },
  { id: "tesla", name: "特斯拉", patterns: [/tesla|特斯拉/i] },
  { id: "nio", name: "蔚来", patterns: [/\bnio\b|蔚来/i] },
  { id: "xpeng", name: "小鹏", patterns: [/xpeng|小鹏/i] },
  { id: "li-auto", name: "理想", patterns: [/理想|li\s?auto/i] },
  { id: "xiaomi-auto", name: "小米汽车", patterns: [/小米/i] },
  { id: "huawei-auto", name: "华为", patterns: [/华为|huawei|问界|\baito\b|鸿蒙智行/i] },
  { id: "zeekr", name: "极氪", patterns: [/zeekr|极氪/i] },
  { id: "leapmotor", name: "零跑", patterns: [/leapmotor|零跑/i] },
  { id: "volkswagen", name: "大众", patterns: [/volkswagen|大众|\bvw\b/i] },
  { id: "toyota", name: "丰田", patterns: [/toyota|丰田/i] },
  { id: "bmw", name: "宝马", patterns: [/\bbmw\b|宝马/i] },
  { id: "mercedes", name: "奔驰", patterns: [/mercedes|奔驰/i] },
  { id: "geely", name: "吉利", patterns: [/geely|吉利/i] },
  { id: "changan", name: "长安", patterns: [/changan|长安/i] },
  { id: "chery", name: "奇瑞", patterns: [/chery|奇瑞/i] },
  { id: "great-wall", name: "长城", patterns: [/长城|\bgwm\b|哈弗|坦克|魏牌/i] },
  { id: "saic", name: "上汽", patterns: [/saic|上汽|五菱|荣威|名爵|\bmg\b/i] },
  { id: "gac", name: "广汽", patterns: [/gac|广汽|埃安|传祺|昊铂/i] },
  { id: "dongfeng", name: "东风", patterns: [/东风|dongfeng/i] },
  { id: "faw", name: "一汽", patterns: [/一汽|\bfaw\b|红旗/i] },
  { id: "hozon", name: "哪吒", patterns: [/哪吒|neta|合众/i] },  { id: "catl", name: "宁德时代", patterns: [/catl|宁德时代/i] },
  { id: "nvidia", name: "英伟达", patterns: [/nvidia|英伟达|\borin\b|\bthor\b|cuda/i] },
  { id: "waymo", name: "Waymo", patterns: [/waymo/i] },
  { id: "gm", name: "通用", patterns: [/general motors|\bgm\b|通用汽车/i] },
  { id: "ford", name: "福特", patterns: [/ford|福特/i] },
  { id: "hyundai", name: "现代", patterns: [/hyundai|现代|起亚|\bkia\b/i] },
  { id: "horizon", name: "地平线", patterns: [/horizon|地平线/i] },
  { id: "rivian", name: "Rivian", patterns: [/rivian/i] },
  { id: "lucid", name: "Lucid", patterns: [/lucid/i] },
  { id: "stellantis", name: "Stellantis", patterns: [/stellantis|斯特兰蒂斯/i] },
  { id: "bosch", name: "博世", patterns: [/bosch|博世/i] },
  { id: "continental", name: "大陆集团", patterns: [/continental|大陆集团|马牌/i] },
  { id: "zf", name: "采埃孚", patterns: [/采埃孚|\bzf\b/i] },
  { id: "magna", name: "麦格纳", patterns: [/magna|麦格纳/i] },
  { id: "denso", name: "电装", patterns: [/\bdenso\b|电装/i] },
  { id: "valeo", name: "法雷奥", patterns: [/valeo|法雷奥/i] },
  { id: "aptiv", name: "安波福", patterns: [/aptiv|安波福/i] },
  { id: "forvia", name: "佛瑞亚", patterns: [/forvia|faurecia|hella|佛瑞亚|海拉/i] },
  { id: "mobis", name: "现代摩比斯", patterns: [/mobis|摩比斯/i] },
  { id: "lg-energy", name: "LG新能源", patterns: [/lg\s?energy|lg新能源|lg에너지/i] },
  { id: "panasonic", name: "松下", patterns: [/panasonic|松下/i] },
  { id: "samsung-sdi", name: "三星SDI", patterns: [/samsung\s?sdi|三星sdi/i] },
  { id: "sk-on", name: "SK On", patterns: [/sk\s?on\b/i] },
  { id: "nxp", name: "恩智浦", patterns: [/\bnxp\b|恩智浦/i] },
  { id: "infineon", name: "英飞凌", patterns: [/infineon|英飞凌/i] },
  { id: "qualcomm", name: "高通", patterns: [/qualcomm|高通|snapdragon|骁龙/i] },
  { id: "mobileye", name: "Mobileye", patterns: [/mobileye/i] },
  { id: "hesai", name: "禾赛", patterns: [/hesai|禾赛/i] },
  { id: "robosense", name: "速腾聚创", patterns: [/robosense|速腾聚创/i] },
];

/** 这些域名上的文章，发布方就是对应的公司（托管平台不算）。 */
export const PUBLISHER_DOMAINS: ReadonlyArray<{ entityId: string; domains: readonly string[] }> = [
  { entityId: "byd", domains: ["byd.com"] },
  { entityId: "tesla", domains: ["tesla.com"] },
  { entityId: "nio", domains: ["nio.com", "nio.cn"] },
  { entityId: "xpeng", domains: ["xpeng.com"] },
  { entityId: "li-auto", domains: ["lixiang.com"] },
  { entityId: "xiaomi-auto", domains: ["xiaomi.com"] },
  { entityId: "zeekr", domains: ["zeekr.com"] },
  { entityId: "waymo", domains: ["waymo.com"] },
  { entityId: "rivian", domains: ["rivian.com"] },
  { entityId: "bosch", domains: ["bosch.com", "bosch-presse.de"] },
  { entityId: "continental", domains: ["continental.com"] },
  { entityId: "zf", domains: ["zf.com"] },
  { entityId: "magna", domains: ["magna.com"] },
  { entityId: "denso", domains: ["denso.com", "denso.global"] },
  { entityId: "valeo", domains: ["valeo.com"] },
  { entityId: "aptiv", domains: ["aptiv.com"] },
  { entityId: "lg-energy", domains: ["lgensol.com"] },
  { entityId: "panasonic", domains: ["panasonic.com", "panasonic-news.com"] },
  { entityId: "samsung-sdi", domains: ["samsungsdi.com"] },
  { entityId: "nxp", domains: ["nxp.com"] },
  { entityId: "infineon", domains: ["infineon.com"] },
  { entityId: "qualcomm", domains: ["qualcomm.com"] },
  { entityId: "mobileye", domains: ["mobileye.com"] },
  { entityId: "hesai", domains: ["hesaitech.com"] },
  { entityId: "robosense", domains: ["robosense.ai"] },
];

/** 原文里的这些写法也算提到了对应公司。 */
export const IDENTITY_CONTEXT_ALIASES: ReadonlyArray<{ entityId: string; pattern: RegExp }> = [
  { entityId: "huawei-auto", pattern: /问界|享界|智界|尊界|鸿蒙智行/i },
  { entityId: "saic", pattern: /五菱|荣威|名爵|智己/i },
  { entityId: "gac", pattern: /埃安|传祺|昊铂/i },
  { entityId: "geely", pattern: /领克|银河|路特斯/i },
  { entityId: "changan", pattern: /深蓝|启源|阿维塔/i },
  { entityId: "great-wall", pattern: /哈弗|坦克|魏牌|欧拉/i },
  { entityId: "chery", pattern: /星途|捷途/i },
  { entityId: "byd", pattern: /腾势|方程豹|仰望/i },
  { entityId: "dongfeng", pattern: /岚图|猛士/i },
  { entityId: "faw", pattern: /红旗|奔腾/i },
  { entityId: "nio", pattern: /乐道|firefly/i },
  { entityId: "xpeng", pattern: /小鹏汇天/i },
  { entityId: "forvia", pattern: /海拉|hella/i },
  { entityId: "mobis", pattern: /摩比斯/i },
  { entityId: "qualcomm", pattern: /骁龙|snapdragon/i },
  { entityId: "bosch", pattern: /博世/i },
];
