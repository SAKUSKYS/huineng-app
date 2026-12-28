# 汇能智能 · 移动客户端

Android 手机与平板共用一个安装包。客户端直连项目 API。手机和平板均可查看配电一次图、光储功率流、电能质量、历史采样和告警。在「运维」中可安排巡检、逐项登记、将异常转为工单并跟进指派和完工。进入「分析 → 能源统计」可查看近 24 小时或近 7 天的电量估算与时段覆盖率。平板支持三维故障定位、自定义全屏看板和多设备对比。

0.28.0 增加扫码抄换表、维保执行、光储分析、多站经营和电费报表 PDF 导出。平板三维看板可按供电事件回看趋势并核对操作状态。多站经营限本机综合站管理员，现场登记需联网和对应授权。

0.27.0 在「分析」中增加需量分析、分时电费、电费账本和供电复盘。可按 15 分钟核对超限、用电缺口和移峰前后的负荷。在「设备 → 备品备件」可按库位查看库存和工单领退料。电费账本与备件查询需要登录并具备相应权限。

0.13.0 支持查看测点采集质量和历史统计。按日期、网关和设备核对分钟覆盖、缺测和补传，点击异常时段定位曲线。平板宽屏可同时查看测点目录、分钟分布与统计曲线。需要项目服务提供采集质量和测点统计接口。

0.12.0 支持查看本人登录会话、注销其他设备，并按值班需要设置告警免打扰。

0.11.1 将站点绑定、设备扫码和现场拍照整合到应用内取景页。筛选、报表和设置使用统一选择栏，长列表支持搜索。巡检日期可在月历中选择。

0.11.0 增加值班台、告警回放、设备履历、扫码定位、巡检草稿与复查、现场照片、交接班、班次能耗、日报打印、在岗提醒、桌面小组件和多站点管理。照片和交接班需要项目服务支持相应接口。

[使用手册](mobile/README.md) · [项目服务](https://github.com/SAKUSKYS/huineng-platform/tree/dev) · [三维模型](https://github.com/SAKUSKYS/huineng-models/tree/dev) · [开发日志](https://github.com/SAKUSKYS/huineng-docs/blob/dev/docs/开发日志.md)

## 构建 Android 调试包

Windows 需安装 Git、Node.js、npm 和 JDK 17 或更高版本。首次构建需要联网。在仓库根目录运行以下命令。

```powershell
npm ci
npm run prepare:3d
.\mobile\android\build-debug.ps1 -FetchTools
.\mobile\android\build-debug.ps1 -VerifyOnly
```

安装包生成在 `.qa/android/huineng-debug.apk`。本机生成的调试密钥只保存在本地。覆盖安装需要沿用相同签名。开发分支不提供正式发行包。

首次启动可输入 HTTPS 站点地址或扫码绑定。没有项目服务时可先查看随包的配电房离线快照。USB 联调在电脑上启动站点后运行「连接安卓平板.bat」。

## 源码与测试

| 路径 | 内容 |
| --- | --- |
| [mobile/android](mobile/android) | Android 原生工程、站点会话、扫码、通知与打包脚本 |
| [mobile/www](mobile/www) | 手机与平板的监测界面 |
| [mobile/energy.ts](mobile/energy.ts) | 随包构建的电价、购售电、移峰和电费底稿计算入口 |
| [mobile/twin](mobile/twin) | 三维场景、触摸操作和仪表镜头 |
| [mobile/prepare-twin.mjs](mobile/prepare-twin.mjs) | 三维和电费计算各自固定的平台、模型仓依赖版本 |

`npm run test:reports` 单独运行需量、电费、账本、供电复盘与备件查询测试。首次运行会准备指定版本的电费计算源码。

`npm run test:field` 单独检查抄换表、维保执行、光储、多站、打印和三维设备诊断。

`npm test` 包含以上检查，并使用本机 Edge 测试手机和平板布局、WebGL、电气监测、采样明细、告警和开关交互。涉及实际 API 的测试及站点要求见[使用手册](mobile/README.md#构建与站点码)。

客户端早期开发记录从 [huineng-platform 的移动端目录](https://github.com/SAKUSKYS/huineng-platform/tree/44e8564ff816bc118616fbff0587f8133cdbe1b4/mobile) 按路径提取，原提交仍可查阅。后续客户端开发在本仓库的 `dev` 分支进行。

## 许可

© 2026 SAKUSKY。自有代码按 HSL-NC 1.0 允许个人学习、非商业研究和本地修改。商业使用、对外分发及生产部署须另行授权。

[许可范围](LICENSE) · [非商业条款](LICENSES/HSL-NC-1.0.md) · [商业条款](LICENSES/HSL-Commercial-1.0.md) · [第三方组件](mobile/android/licenses/THIRD_PARTY_NOTICES.md)
