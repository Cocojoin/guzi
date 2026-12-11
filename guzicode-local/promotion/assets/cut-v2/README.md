# 推广页面切图说明

本目录资产均从本项目收到的原始设计稿重新裁切，未使用其他任务的产出文件。

卡片插画使用原设计稿裁切作为编辑参考，通过内置图像编辑重新提取主体，并经本地色键清理生成透明 PNG。页面实际使用 `goods-card-art-transparent.png` 与 `report-card-art-transparent.png`，不再包含白色矩形底、圆角卡片或外部阴影。

## 原始设计稿

- `ChatGPT Image 2026年9月10日 10_30_48.png`：推广中心，960 × 1639
- `ChatGPT Image 2026年9月10日 10_47_13.png`：商品推广图，840 × 1872
- `ChatGPT Image 2026年9月10日 11_54_59.png`：寄售月报，941 × 1672

## 资产职责

| 文件 | 用途 | 页面锚点 |
|---|---|---|
| `center-hero-art.png` | 推广中心顶部吉祥物与谷子卡片 | 右下锚定，等比缩放 |
| `goods-card-art-transparent.png` | “商品推广图”透明功能卡插画 | 右下锚定，等比缩放 |
| `report-card-art-transparent.png` | “经营月报”透明功能卡插画 | 右下锚定，等比缩放 |
| `goods-page-header-transparent.png` | 商品推广图页面透明顶部插画 | 右下锚定，等比缩放 |
| `report-page-header-transparent.png` | 寄售月报页面透明顶部插画 | 右侧锚定，等比缩放 |

文字、按钮、卡片、搜索框、分类标签、统计数据和导航均由 WXML/WXSS 渲染，不烘焙进图片，以支持真实数据、点击状态和不同屏幕尺寸。
