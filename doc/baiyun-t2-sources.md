# 广州白云 T2 地图依据与示意范围

[回到行程说明](baiyun-t2.md)

**在演示里，3F 可办理值机，也有查验后的登机口。** 旅客从哪层登机取决于完整编号。公共区和候机区即使同层，也需要经过相应查验。地图只供出发行程演示，现场请查航显、登机牌和指示牌。

## 本次核对的公开数据

| 数据 | 能核对的内容 | 使用限制 |
| --- | --- | --- |
| [项目早期对南航中转说明的记录](https://github.com/cytochronne/RBCC/blob/8f512b8742eba39f3aed091a5ab61ecb6c9eac18/doc/baiyun-t2.md#L74)与[南航原文入口](https://www.csair.com/cn/tourguide/faq/airport/free-zhongzhuan.shtml) | 项目记录了三层公众区值机、东五及东六指廊和东连廊三层国际出发、北指廊四层国际出发。 | 此次读取了项目记录，未能直接复核南航原文。记录只能支持楼层功能的设计方向，不能确定单个登机口或航司柜台的现行安排。 |
| [广州轨道站名目录快照](https://github.com/E-Rail/Just-Go/blob/eabf036ec51f35b62b83cc700b8083d59cf4cb1e/DataPacks/sources/official-resources/guangzhou_station_information.json)与[广州线网快照](https://github.com/E-Rail/Just-Go/blob/eabf036ec51f35b62b83cc700b8083d59cf4cb1e/DataPacks/universal/4401.json) | 地铁 3 号线的机场北（T2）与城际的白云机场北（T2）是两个不同车站。站名目录的外部编号分别为 330 和 7103。 | 站名目录标注核对日期为 2026-07-23。快照由第三方整理，无法核实车站内的站台标高、闸机、无障碍电梯位置和运营状态。 |
| [机场地面要素快照](https://github.com/LiuDecheng111/navchart-poc/blob/2a010020a30e908e9f289f1bc3687c65a82e3e85/data/china_airports_ground.geojson)与[旧版 Web 点位快照](https://github.com/cytochronne/RBCC/blob/8f512b8742eba39f3aed091a5ab61ecb6c9eac18/frontend/src/indoor/osm.json) | 按白云机场代码 ZGGG 核对地面要素类别。项目已有 T2 外轮廓与 68 个登机口坐标点，部分点对应多个编号。 | 数据中的 `aeroway=parking_position` 代表飞机停机位，不能据此推断汽车停车场。外轮廓无法确定柜台布局和室内通行距离。 |

原始地理数据含 © [OpenStreetMap contributors](https://www.openstreetmap.org/copyright)，按 [ODbL 1.0](https://opendatacommons.org/licenses/odbl/1-0/) 提供。轨道资料只用于比对站名及线路关系。

## 项目提供的三维参考

依据 [T2 Walk 的模型说明](https://github.com/panzersaikou/model_T2/blob/358ee06e2b3035b556f1b6c06b95993e8915f1aa/README.md)，以 [walk.json](https://github.com/panzersaikou/model_T2/blob/358ee06e2b3035b556f1b6c06b95993e8915f1aa/assets/walk.json) 的 `maps`、`obstacles`、`spots` 核对轮廓、碰撞范围和交互点。[reference.json](https://github.com/panzersaikou/model_T2/blob/358ee06e2b3035b556f1b6c06b95993e8915f1aa/assets/reference.json) 属于上一版导览。两个文件都标记 `surveyed: false`，用户提供的文件与链接所指版本逐字节一致。Walk 的横轴向东、纵轴向南，坐标和示意层高不能直接换算为现场距离。

| 楼层 | Walk 的轮廓与交互点 |
| --- | --- |
| 1F | 到达大厅与东西两侧分成三块，设 49–54 号门、31–51 号行李转盘，并在两侧设部分登机口。 |
| 2F | 两侧都有指廊，平面包含两处对称留空和一处中转区留空。B253 在西五指廊。 |
| 3F | 出发大厅连向东侧指廊。A145–A151 在东五，A152–A154 在连接段，A135–A143 在更南侧，B156–B166 位于东北侧。 |
| 4F | 中央通道环绕一个大中庭，东北侧伸出一段短廊。A168–A173 在北侧，B155 和 B167 在东北侧。 |

**3F 值机与安检。** Walk 中 41–48 号门位于纵坐标 165.4，13 个值机岛按 C、D、E、F、G、H、J、K、L、M、N、P、Q 排列。每岛两面各有 12 个柜台交互点和 4 个自助值机点，合计 312 个柜台点、52 个自助机点。两侧重复使用 01–12，不能将这些号码当作真实柜台分配表。自助机的纵坐标为 129.87，国内安检与国际联检各 11 个交互点，纵坐标均为 −44.59。这些数字只描述 Walk 资产。

**换层。** Walk 有 16 个电梯交互端点，按名称和目标层配成 8 对。西五连接 1F 与 2F，东五连接 1F 与 3F，国内候机区连接 2F 与 3F。北指廊、东六指廊及餐饮平台各有 3F 至 4F 的连接。两组到达行李提取电梯另连 1F 与 2F。不能把到达通道当作出发旅客的捷径。

### 登机口楼层核对

[Web 路网](../backend/navigation/t2-graph.json) 的 `walk_points` 记录当前演示楼层。[Walk 登机口索引](../backend/navigation/t2-reference-gates.json) 中的 89 个编号已逐个对照 `walk.json` 的 `t=gate` 点位。旧版 Web 的 68 个点位包括两组共用标签 B255/B256、B269/B270，拆开后共 70 个编号。其中 49 个与 Walk 重合，因此合并后共有 **110 个不同编号**。Web 延续两组共用标签，在图上显示为 108 个登机核验点。不能由此推断闸口、机位或登机桥的实际数量。

| Web 楼层 | 与 Walk 一致的编号 | 仅沿用旧 Web 编号，楼层按演示安排 | 编号数 |
| --- | --- | --- | ---: |
| 1F | A50、A51、B50–B52 | A60–A70 | 16 |
| 2F | B168–B173、B238–B247、B250–B279 | 无 | 46 |
| 3F | A135–A143、A145–A154、B156–B166 | A144 | 31 |
| 4F | A168–A173、B155、B167 | A155–A157、A162–A167 | 17 |

- 1F 的远机位候机区与到达区分开。落客或下车的楼层不决定登机楼层。
- A145 至 A154 依照 Walk 放在 3F。B155 和 B167 从 3F 国内候机区换层至 4F 东北侧，4F 的 A 口经国际出发流程抵达。A、B 是演示中的出发分区，不能当作楼层编号。
- 旧版 OSM 快照缺少 `level:ref`。表中 21 个补充编号的楼层用于打通演示流程，尚无现场核对依据。其余 89 个编号与 Walk 一致也不代表实地验证。
- [本地知识库](../backend/navigation/t2-guide.json)提供楼层与手续摘要。查询具体编号时按路网回复，另标明 Walk 是否支持该位置。更新路网或参考索引后，运行 `python -m unittest tests.test_knowledge` 核对全部编号与楼层。

## 需要现场确认的设计

- **交通中心与停车**。项目原有流程在 B1 接入机场北站和综合交通中心（GTC）。地下站台层、停车分区、步行连廊和接驳点之间的相对位置、停车楼编号及开放状态均按示意处理。停车后步行、出租车落客、地铁出站各自有独立的进入过程。
- **入口检查**。进门初检与值机后进入隔离区的旅客安检分开表示。初检设备、所在门口、通道数量及耗时用于演示，现场形式和执行情况请以机场安排为准。
- **无障碍与服务设施**。轮椅协助点、低位柜台、无障碍卫生间、母婴室、饮水点、商店、电梯、楼梯及扶梯的位置属于规划示意。地图中的共享库存只反映演示系统内的取还情况，不能据此判断现场轮椅余量、设备状态或无障碍通行条件。
- **路线测距**。通道长度、转弯、排队和换层时间用于比较路线。现场使用前需取得授权楼层图，逐段核实可通行范围、无障碍设施、入口与管制区边界。

## 后续复核入口

本次网络未能直接读取以下运营方或政府网页。链接供后续核验，不能据此认定本次已核实具体位置或最新开放状态。

- [白云机场航站楼地图](https://www.baiyunairport.com/roommap/terminalMap)和 [T2 互动导览](https://location.seeklane.com/open/index.html?projectCode=byjc_all_t2)
- [南航广州中转说明](https://www.csair.com/cn/tourguide/faq/airport/free-zhongzhuan.shtml)和[白云机场商店目录](https://www.baiyunport.com/byairport-web/shops?type=4)
- [广州地铁各站无障碍设施信息](https://www.gz.gov.cn/attachment/7/7792/7792275/10198934.pdf)和[广州地铁](https://www.gzmtr.com/)
