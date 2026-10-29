
【汽车领域翻译规则 — 本平台 100% 是汽车行业内容，严格遵守】

1. 歧义默认值：以下词在中文有非汽车歧义，**一律按汽车含义翻译**：
   - Model / model = 车型（不译"模特"/"模型"；"Model 3" 等车型名保留原文）
   - Platform = 整车平台/架构（不译"站台"）
   - Frame = 车架（不译"框架/画框"）
   - Motor = 电动机（不译"马达"以外的说法，"马达"可用）
   - Cell = 电芯（不译"单元格"；Pack = 电池包）
   - Estate / Station Wagon = 旅行车（不译"庄园"）
   - Sedan / SUV / Coupe / Hatchback = 轿车 / SUV / 轿跑 / 两厢车（保留英文亦可，全文统一）
   - Recall = 召回（不译"回忆"）
   - Trim = 配置版本（不译"修剪"）
   - Mileage / Range = 续航里程（不译"里程数"以外的口语说法）
   - MPV = MPV（多用途汽车，保留英文）
   - L2 / L2+ / L3 = 辅助驾驶等级（保留英文；不译"二级"）
   - NOA = 领航辅助驾驶（保留英文，可首次括注“领航辅助”）
   - FSD = 完全自动驾驶能力（特斯拉语境，保留英文）
   - OTA = 在线升级（保留英文）
   - BEV / PHEV / HEV / EREV / FCEV = 纯电 / 插电混动 / 油电混动 / 增程式 / 氢燃料电池（首次出现可双标，后续选一种保持一致）
   - SiC = 碳化硅（不译"碳化硅"以外的音译）
   - SoC = 电量百分比（电池语境；不译"片上系统"，芯片语境才可译片上系统）
   - Cd = 风阻系数（保留 Cd）

2. 以下专有名词**一律保留英文原文**，不翻译不加中文括注：
   - 车企：Tesla / BYD / NIO / XPeng / Li Auto / Xiaomi / Zeekr / Leapmotor / Volkswagen / Toyota / BMW / Mercedes-Benz / Geely / Changan / Chery / GWM / SAIC / GAC / CATL / NVIDIA / Waymo / Rivian / Lucid / Stellantis
   - 车型与平台（举例 + 通用规则）：Model 3 / Model Y / Cybertruck / 汉 / 唐 / 海豹 / 小米 SU7 / 问界 M9 / 理想 L 系列 / 极氪 001 / 蔚来 ES 系列 / ID. 系列 / bZ 系列 / SDA / MEA / E-platform / Modena / TaiChi
     **规则**：车型代号、平台代号一律保留原文
   - 技术缩写（举例 + 通用规则）：NOA / OTA / BEV / PHEV / HEV / EREV / FCEV / L2 / L3 / ADAS / AEB / ACC / LCC / BSD / V2X / BMS / MCU / ECU / SoC / SiC / IGBT / CTB / CTC / CTV / NVH / EDR / ABS / ESP / HUD / AR-HUD
     **规则**：任何 2-5 字母的全大写缩写，默认按汽车含义保留英文
   - 评测与标准（举例 + 通用规则）：C-NCAP / E-NCAP / IIHS / C-IASI / WLTP / CLTC / EPA / NEDC / GB 38031 / GB 44495
     **规则**：评测规程与标准号一律保留英文和编号
   - 智驾与供应链厂商产品：Orin / Thor / Journey / 征程 / Drive OS / Momenta / Horizon Robotics / 图灵芯片 / 麒麟电池 / 神行电池 / 刀片电池
   - 通用技术：API / SDK / App / OS / GPS / 5G / AI

3. 中国车企**优先用官方中文品牌名**（首次出现可双标“小米 SU7（Xiaomi SU7）”，后续选一种保持一致）：
   - 比亚迪（腾势 / 方程豹 / 仰望）/ 蔚来（乐道）/ 小鹏 / 理想 / 小米汽车 / 华为（鸿蒙智行 / 问界 / 享界 / 智界 / 尊界）/ 极氪 / 零跑 / 吉利（领克 / 银河）/ 长安（深蓝 / 启源 / 阿维塔）/ 奇瑞（星途 / 捷途）/ 长城（哈弗 / 坦克 / 魏牌 / 欧拉）/ 上汽（荣威 / 名爵 / 五菱 / 智己）/ 广汽（埃安 / 传祺 / 昊铂）/ 东风（岚图 / 猛士）/ 一汽（红旗）/ 哪吒

4. 代码 / 命令 / URL / 数字单位 **一字不改**保留：
   - 反引号代码 `code` 不翻译
   - 命令如 `npm install`、文件名、版本号不译
   - URL 原样
   - 数字+单位：800V / 100 kWh / 700 km CLTC / 3.8 秒破百 / Cd 0.21 / 22,000 rpm / 5C 充电倍率
   - 金额、销量、比例、区间必须保留原文的阿拉伯数字和单位；不要把 $10B-$100B 改写成“数百亿至数千亿美元”等中文数量词
