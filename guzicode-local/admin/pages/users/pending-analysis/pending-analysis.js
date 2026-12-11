const productsRepository = require("../../../../utils/productsRepository");
const usersRepository = require("../../../../utils/usersRepository");
const { buildPendingSettlementItems } = require("../../../../utils/settlementPresentation");
const { getUserRateFraction, normalizeRateFraction } = require("../../../../utils/consignmentRate");

function pad2(value) { return String(value).padStart(2, "0"); }
function fmt2(value) { return Number(value || 0).toFixed(2); }
function belongsToUser(product, user) {
  if (!product || !user) return false;
  const ownerId = String(product.ownerUserId || "");
  const userId = String(user._id || user.id || "");
  if (ownerId && ownerId === userId) return true;
  const owner = String(product.owner || "");
  return [user.nickname, user.account, userId].map((item) => String(item || "")).includes(owner);
}

Page({
  data: {
    userId: "", user: null,
    items: [], metrics: { payable: "0.00", count: 0, commission: "0.00", platform: "0.00" }
  },
  async onLoad(options) {
    this.setData({
      userId: decodeURIComponent(options.userId || "")
    });
    await this.loadData();
  },
  async loadData() {
    wx.showLoading({ title: "加载中" });
    try {
      const user = await usersRepository.getUserById(this.data.userId);
      if (!user) throw new Error("用户不存在");
      const products = await productsRepository.getAllProducts({ forceRefresh: true });
      const items = products.filter((item) => belongsToUser(item, user) && Number(item.soldCount || 0) > 0)
        .flatMap((item) => buildPendingSettlementItems(item, getUserRateFraction(user)))
        .map((item, index) => {
          const commission = Number(item.totalPrice || 0) * normalizeRateFraction(item.rateFraction);
          const platform = Math.max(0, Number(item.saleAmount || 0) - Number(item.payableAmount || 0));
          return { ...item, orderNo: `DD${String(item.soldTimeText || "").replace(/\D/g, "").slice(0, 8)}${pad2(index + 1)}`, commissionText: fmt2(commission), platformText: fmt2(platform) };
        });
      this.setData({
        user,
        items,
        metrics: {
          payable: fmt2(items.reduce((sum, item) => sum + Number(item.payableAmount || 0), 0)),
          count: items.reduce((sum, item) => sum + Number(item.soldQty || 0), 0),
          commission: fmt2(items.reduce((sum, item) => sum + Number(item.totalPrice || 0) * normalizeRateFraction(item.rateFraction), 0)),
          platform: fmt2(items.reduce((sum, item) => sum + Math.max(0, Number(item.saleAmount || 0) - Number(item.payableAmount || 0)), 0))
        }
      });
    } catch (error) {
      wx.showToast({ title: "待结算数据加载失败", icon: "none" });
    } finally { wx.hideLoading(); }
  }
});
