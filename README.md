# 🚌 香港巴士到站小工具 (hk-bus-eta)

一個手機優先嘅網頁小工具，一撳即睇香港巴士／小巴實時到站時間。
唔使裝 app，唔使登入，開條 link 就用到。

## 功能

- **三間營辦商**：九巴／龍運、城巴、專線小巴（港島／九龍／新界分開揀，唔怕同編號撞線）
- **搜尋路線 → 揀方向 → 撳上車站**，即刻顯示嚟緊三班到站時間（分鐘 + 鐘點）
- **⭐ 我的最愛**：常用路線＋車站一撳收藏，開頁即睇下一班；只儲喺你自己瀏覽器，唔上載
- **最遲出門時間**：入埋行去車站要幾多分鐘，幫你計最遲幾點要出門，趕唔切會照直講
- **預定班次標明**：寫住「預定班次」嘅係原定開車時間，唔係 GPS 實時定位；總站上車建議預留 2–3 分鐘
- 每 30 秒自動更新；查唔到數據會照直講，唔會亂估

## 數據來源

全部用 [DATA.GOV.HK](https://data.gov.hk) 官方實時到站 API，冇第三方轉載：

| 營辦商 | API |
|---|---|
| 九巴／龍運 | `https://data.etabus.gov.hk/v1/transport/kmb/` |
| 城巴 | `https://rt.data.gov.hk/v2/transport/citybus/` |
| 專線小巴 | `https://data.etagmb.gov.hk/` |

到站時間只供參考，實際以車站現場為準。

## 點用／點部署

純靜態網頁（HTML + CSS + JavaScript），冇後端、冇 build step：

- 本機試：用任何靜態伺服器開呢個資料夾，例如 `python3 -m http.server`
- 上線：GitHub Pages（Settings → Pages → Deploy from branch → `main` / root）

## 私隱

- 冇追蹤、冇分析、冇廣告
- 「我的最愛」同「行去車站分鐘」只儲喺用戶自己裝置嘅 `localStorage`
- 唔會要求定位

## 授權

MIT License，歡迎 fork 改嚟自己用。

Made with Friday 🐱
