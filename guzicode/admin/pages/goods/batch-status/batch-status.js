const productsRepository = require("../../../../utils/productsRepository");
const { buildProductCard } = require("../../../../utils/productPresentation");
const { addOperationLog, formatFailureContext } = require("../../../../utils/adminSettings");
const usersRepository = require("../../../../utils/usersRepository");
const { getUserRateFraction } = require("../../../../utils/consignmentRate");
const { navigateAdminRoot } = require("../../../../utils/adminNavigation");
const { getVisibleShopChannels } = require("../../../../utils/shopChannelsRepository");

function money(value) {
  return Number(value || 0).toFixed(2);
}

function sanitizeMoney(value) {
  return String(value || "").replace(/[^\d.]/g, "").replace(/(\..*)\./g, "$1");
}

Page({
  data: {
    ids: [],
    items: [],
    targetStatus: "up",
    remark: "",
    buttonText: "确认修改",
    submitting: false,
    hasLoaded: false,
    statusBarHeight: 20,
    navBarHeight: 44,
    contentPaddingTop: 64
  },

  onLoad(options) {
    const ids = String(options.ids || "")
      .split(",")
      .map((item) => item.trim())
      .filter(Boolean);

    const sysInfo = wx.getSystemInfoSync();
    const menuBtn = wx.getMenuButtonBoundingClientRect();
    const statusBarHeight = sysInfo.statusBarHeight || 20;
    const capGap = menuBtn ? (menuBtn.top - statusBarHeight) * 2 : 8;
    const navBarHeight = menuBtn ? menuBtn.height + capGap : 44;
    this.setData({
      ids,
      statusBarHeight,
      navBarHeight,
      contentPaddingTop: statusBarHeight + navBarHeight
    });
  },

  async onShow() {
    // 页面从后台恢复时不要重新加载，避免覆盖用户已经选择的状态、
    // 出售数量和实际出售额。只有首次进入该批量修改页时加载商品。
    if (this.data.hasLoaded) return;
    try {
      const items = (await productsRepository.getProductsByIds(this.data.ids))
        .map(buildProductCard)
        .map((item) => ({
          ...item,
          soldQuantity: "",
          saleAmount: "",
          buyerRemark: ""
        }));
      const targetStatus = items.length && items.every((item) => item.displayStatus === "up") ? "down" : "up";
      this.setData({ items, targetStatus, buttonText: "确认修改", hasLoaded: true });
    } catch (error) {
      wx.showToast({
        title: "商品加载失败",
        icon: "none"
      });
    }
  },

  chooseTarget(event) {
    const targetStatus = event.currentTarget.dataset.value;
    let buttonText = "确认修改";
    let items = this.data.items;
    if (targetStatus === "sold") {
      buttonText = `确认修改（${this.data.items.length}）`;
      items = items.map((item) => {
        if (item.soldQuantity || Number(item.remainingCount || 0) <= 0) return item;
        return {
          ...item,
          soldQuantity: "1",
          saleAmount: money(item.price)
        };
      });
    }
    this.setData({
      targetStatus,
      buttonText,
      items
    });
  },

  onRemarkInput(event) {
    this.setData({
      remark: event.detail.value
    });
  },

  onSoldQuantityInput(event) {
    const id = event.currentTarget.dataset.id;
    const items = this.data.items.map((item) => {
      if (item.id !== id) return item;
      const max = Number(item.remainingCount || 0);
      const qty = Math.max(0, Math.min(max, Math.floor(Number(event.detail.value || 0))));
      return { ...item, soldQuantity: qty ? String(qty) : "", saleAmount: qty ? money(Number(item.price || 0) * qty) : "" };
    });
    this.setData({ items });
  },

  changeSoldQuantity(event) {
    const id = event.currentTarget.dataset.id;
    const delta = Number(event.currentTarget.dataset.delta || 0);
    const items = this.data.items.map((item) => {
      if (item.id !== id) return item;
      const max = Number(item.remainingCount || 0);
      const qty = Math.max(0, Math.min(max, Number(item.soldQuantity || 0) + delta));
      return { ...item, soldQuantity: qty ? String(qty) : "", saleAmount: qty ? money(Number(item.price || 0) * qty) : "" };
    });
    this.setData({ items });
  },

  onSaleAmountInput(event) {
    const id = event.currentTarget.dataset.id;
    const items = this.data.items.map((item) => item.id === id
      ? { ...item, saleAmount: sanitizeMoney(event.detail.value) }
      : item);
    this.setData({ items });
  },

  onBuyerRemarkInput(event) {
    const id = event.currentTarget.dataset.id;
    const items = this.data.items.map((item) => item.id === id
      ? { ...item, buyerRemark: String(event.detail.value || "").slice(0, 100) }
      : item);
    this.setData({ items });
  },

  async handleNext() {
    if (!this.data.items.length) {
      wx.showToast({
        title: "请先选择商品",
        icon: "none"
      });
      return;
    }

    if (this.data.targetStatus === "sold") {
      await this.submitSold();
      return;
    }

    if (this.data.items.some((item) => item.displayStatus === this.data.targetStatus)) {
      wx.showToast({ title: "部分商品已是该状态，请重新选择", icon: "none" });
      return;
    }

    if (this.data.targetStatus === "up") {
      const visibleShopChannels = await getVisibleShopChannels();
      if (visibleShopChannels.length > 0) {
        wx.navigateTo({ url: `/admin/pages/goods/batch-links/batch-links?ids=${this.data.ids.join(",")}` });
        return;
      }
    }

    try {
      await productsRepository.bulkUpdateStatus(this.data.ids, this.data.targetStatus);
      await addOperationLog({
        title: this.data.targetStatus === "up" ? "批量上架商品" : "批量下架商品",
        target: `${this.data.ids.length} 件商品`,
        type: "商品",
        note: this.data.ids.slice(0, 5).join("、")
      });
      wx.showToast({
        title: "状态修改成功",
        icon: "success"
      });
      setTimeout(() => {
        wx.navigateBack();
      }, 400);
    } catch (error) {
      await addOperationLog({
        title: this.data.targetStatus === "up" ? "批量上架商品" : "批量下架商品",
        target: `${this.data.ids.length} 件商品`,
        type: "商品",
        note: formatFailureContext(error, this.data.ids.slice(0, 5).join("、")),
        success: false
      });
      wx.showToast({
        title: "状态修改失败",
        icon: "none"
      });
    }
  },

  async submitSold() {
    const sales = this.data.items.map((item) => ({
      id: item.id,
      qty: Number(item.soldQuantity || 0),
      price: Number(item.price || 0),
      saleAmount: Number(item.saleAmount || 0),
      buyerRemark: item.buyerRemark || ""
    }));
    if (sales.some((item) => !Number.isInteger(item.qty) || item.qty <= 0)) {
      wx.showToast({ title: "请填写每件商品的成交数量", icon: "none" });
      return;
    }
    if (sales.some((sale) => {
      const item = this.data.items.find((candidate) => candidate.id === sale.id);
      return !item || sale.qty > Number(item.remainingCount || 0);
    })) {
      wx.showToast({ title: "成交数量不能超过剩余数量", icon: "none" });
      return;
    }
    if (sales.some((item) => !Number.isFinite(item.saleAmount) || item.saleAmount <= 0)) {
      wx.showToast({ title: "请填写每件商品的实际出售额", icon: "none" });
      return;
    }
    try {
      this.setData({ submitting: true });
      wx.showLoading({ title: "提交中", mask: true });
      const users = await usersRepository.listConsignmentUsers();
      const userMap = new Map(users.map((item) => [String(item._id || ""), item]));
      await productsRepository.bulkRecordProductSales(sales, (product) => getUserRateFraction(userMap.get(String(product.ownerUserId || ""))));
      await addOperationLog({
        title: "批量标记售出",
        target: `${sales.length} 件商品`,
        type: "商品",
        note: sales.map((item) => `${item.id}×${item.qty}`).slice(0, 5).join("、")
      });
      wx.hideLoading();
      wx.showToast({ title: "状态修改成功", icon: "success" });
      setTimeout(() => wx.reLaunch({ url: "/admin/pages/goods/list/list" }), 500);
    } catch (error) {
      wx.hideLoading();
      await addOperationLog({ title: "批量标记售出", target: `${sales.length} 件商品`, type: "商品", note: formatFailureContext(error), success: false });
      wx.showToast({ title: "状态修改失败", icon: "none" });
    } finally {
      this.setData({ submitting: false });
    }
  },

  goBack() {
    wx.navigateBack({
      fail: () => {
        wx.reLaunch({
          url: "/admin/pages/goods/list/list"
        });
      }
    });
  },

  goStats() {
    navigateAdminRoot("/admin/pages/stats/stats");
  },

  goGoods() {
    navigateAdminRoot("/admin/pages/goods/list/list");
  },

  goUsers() {
    navigateAdminRoot("/admin/pages/users/users");
  },

  goSettings() {
    navigateAdminRoot("/admin/pages/settings/settings");
  }
});
