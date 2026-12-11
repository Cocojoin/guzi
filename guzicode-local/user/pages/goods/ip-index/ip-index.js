const productsRepository = require("../../../../utils/productsRepository");
const { getDisplayStatus, getInventoryCounts } = require("../../../../utils/productPresentation");

function tone(index) {
  return ["pink", "purple", "blue", "green", "orange"][index % 5];
}

function initials(value) {
  return String(value || "IP").trim().slice(0, 1) || "IP";
}

function filterIps(ips, keyword) {
  const normalizedKeyword = String(keyword || "").trim().toLowerCase();
  if (!normalizedKeyword) return ips;
  return ips.filter((item) => String(item.ip || "").toLowerCase().includes(normalizedKeyword));
}

Page({
  data: {
    keyword: "",
    ips: [],
    filteredIps: [],
    loading: true,
    hasLoaded: false,
    loadError: ""
  },

  onLoad() {
    this._loadToken = 0;
    this.load();
  },

  onPullDownRefresh() {
    this.load({ forceRefresh: true }).finally(() => wx.stopPullDownRefresh());
  },

  async load(options = {}) {
    const loadToken = ++this._loadToken;
    this.setData({ loading: true, loadError: "" });
    try {
      const rawProducts = await productsRepository.getIpSummaryProducts({
        forceRefresh: options.forceRefresh === true
      });
      if (loadToken !== this._loadToken) return;

      const byIp = new Map();
      rawProducts.forEach((product) => {
        if (getDisplayStatus(product) !== "up") return;
        const ip = String(product.ip || "").trim();
        if (!ip) return;

        const row = byIp.get(ip) || { ip, roles: new Set(), saleCount: 0 };
        row.saleCount += getInventoryCounts(product).remainingCount;
        if (product.role) row.roles.add(product.role);
        byIp.set(ip, row);
      });

      const ips = Array.from(byIp.values())
        .map((item, index) => ({
          ip: item.ip,
          saleCount: item.saleCount,
          roleCount: item.roles.size,
          initials: initials(item.ip),
          tone: tone(index)
        }))
        .sort((left, right) => left.ip.localeCompare(right.ip, "zh-Hans-CN"));

      this.setData({
        ips,
        filteredIps: filterIps(ips, this.data.keyword),
        loading: false,
        hasLoaded: true,
        loadError: ""
      });
    } catch (error) {
      if (loadToken !== this._loadToken) return;
      const loadError = String(error.userMessage || error.message || "IP 列表加载失败，请重试");
      console.error("全部 IP 加载失败:", error);
      this.setData({ loading: false, loadError });
    }
  },

  retryLoad() {
    this.load({ forceRefresh: true });
  },

  onSearch(event) {
    const keyword = String(event.detail.value || "").trim();
    this.setData({ keyword, filteredIps: filterIps(this.data.ips, keyword) });
  },

  openIp(event) {
    const ip = event.currentTarget.dataset.ip;
    if (ip) {
      wx.navigateTo({
        url: `/user/pages/goods/ip-list/ip-list?mode=ip&ip=${encodeURIComponent(ip)}`
      });
    }
  },

  goBack() {
    wx.navigateBack({ fail: () => wx.reLaunch({ url: "/user/pages/goods/list/list" }) });
  }
});
