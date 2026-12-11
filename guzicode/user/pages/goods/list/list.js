const productsRepository = require("../../../../utils/productsRepository");
const { buildProductCard } = require("../../../../utils/productPresentation");
const { selectLatestListingDay } = require("../../../../utils/newArrivals");
const session = require("../../../../utils/session");
const { withAuthRedirect } = require("../../../../utils/authRedirect");
const { buildShareAppMessage, buildShareTimeline, enableShareMenus } = require("../../../../utils/share");

function tone(index) {
  return ["pink", "purple", "blue", "green", "orange"][index % 5];
}

function initials(value) {
  return String(value || "IP").trim().slice(0, 1) || "IP";
}

function summarize(products) {
  const map = new Map();
  products.forEach((product) => {
    const ip = String(product.ip || "").trim();
    if (!ip) return;
    const row = map.get(ip) || { ip, roles: new Set(), saleCount: 0, latest: 0 };
    if (product.role) row.roles.add(product.role);
    row.saleCount += Math.max(0, Number(product.remainingCount || 0));
    row.latest = Math.max(
      row.latest,
      new Date(product.updatedAt || 0).getTime() || 0,
      new Date(product.createdAt || 0).getTime() || 0
    );
    map.set(ip, row);
  });
  return [...map.values()]
    .map((row, index) => ({
      ...row,
      roleCount: row.roles.size,
      initials: initials(row.ip),
      tone: tone(index)
    }))
    .sort((left, right) => right.latest - left.latest);
}

Page({
  data: {
    loading: true,
    loadError: "",
    ipSummaries: [],
    shortcutIps: [],
    leftProducts: [],
    rightProducts: [],
    showBackToTop: false
  },

  onLoad() {
    enableShareMenus();
  },

  onShow() {
    const tabBar = this.getTabBar && this.getTabBar();
    if (tabBar) tabBar.setData({ selected: 0 });
    this.loadProducts();
  },

  onPageScroll(event) {
    const show = Number(event.scrollTop || 0) > 160;
    if (show !== this.data.showBackToTop) this.setData({ showBackToTop: show });
  },

  async loadProducts() {
    this.setData({ loading: true, loadError: "" });
    try {
      const homeData = await productsRepository.getHomeProducts();
      const products = homeData.products.map(buildProductCard).filter((item) => item.displayStatus === "up");
      const ips = summarize(homeData.summaries.map(buildProductCard).filter((item) => item.displayStatus === "up"));
      const latest = selectLatestListingDay(products).products.map((item) => ({
        id: item.id || item._id,
        picture: item.picture,
        displayTitle: item.displayTitle || item.title,
        priceText: item.priceText,
        remainingCount: item.remainingCount,
        ipInitial: initials(item.ip),
        roleInitial: initials(item.role)
      }));
      this.setData({
        loading: false,
        ipSummaries: ips,
        shortcutIps: ips.slice(0, 7),
        leftProducts: latest.filter((item, index) => index % 2 === 0),
        rightProducts: latest.filter((item, index) => index % 2 === 1)
      });
    } catch (error) {
      console.error("商品首页加载失败:", error);
      this.setData({
        loading: false,
        loadError: String(error.userMessage || error.message || "数据服务调用失败")
      });
    }
  },

  retryLoadProducts() {
    this.loadProducts();
  },

  scrollToTop() {
    wx.pageScrollTo({ scrollTop: 0, duration: 300 });
  },

  goSearch() {
    wx.navigateTo({ url: "/user/pages/goods/search/search" });
  },

  openIp(event) {
    const ip = event.currentTarget.dataset.ip;
    if (ip) wx.navigateTo({ url: `/user/pages/goods/ip-list/ip-list?mode=ip&ip=${encodeURIComponent(ip)}` });
  },

  openAllIps() {
    wx.navigateTo({ url: "/user/pages/goods/ip-index/ip-index" });
  },

  openProduct(event) {
    const id = event.currentTarget.dataset.id;
    if (!id) return;
    const detail = `/user/pages/goods/detail/detail?id=${encodeURIComponent(id)}`;
    wx.navigateTo({ url: session.getSession() ? detail : withAuthRedirect("/auth/pages/entry/entry", detail) });
  },

  onShareAppMessage() {
    return buildShareAppMessage({ title: "谷圈星社 | 商品记录", path: "/user/pages/goods/list/list" });
  },

  onShareTimeline() {
    return buildShareTimeline({ title: "谷圈星社 | 商品记录" });
  }
});
