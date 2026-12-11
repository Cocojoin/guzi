const { navigateAdminRoot } = require("../../../utils/adminNavigation");
const session = require("../../../utils/session");

Page({
  data: {
    statusBarHeight: 20,
    navBarHeight: 44,
    contentPaddingTop: 64
  },

  onLoad() {
    const currentSession = session.getSession();
    if (!currentSession || currentSession.role !== "admin") {
      wx.reLaunch({ url: "/auth/pages/entry/entry" });
      return;
    }
    const sysInfo = wx.getSystemInfoSync();
    const menuBtn = wx.getMenuButtonBoundingClientRect();
    const statusBarHeight = sysInfo.statusBarHeight || 20;
    const capGap = menuBtn ? (menuBtn.top - statusBarHeight) * 2 : 8;
    const navBarHeight = menuBtn ? menuBtn.height + capGap : 44;
    this.setData({ statusBarHeight, navBarHeight, contentPaddingTop: statusBarHeight + navBarHeight });
  },

  openGoodsPoster() {
    wx.navigateTo({ url: "/promotion/pages/goods/goods" });
  },

  openMonthReport() {
    wx.navigateTo({ url: "/promotion/pages/report/report" });
  },

  goStats() { navigateAdminRoot("/admin/pages/stats/stats"); },
  goGoods() { navigateAdminRoot("/admin/pages/goods/list/list"); },
  goPromotion() {},
  goUsers() { navigateAdminRoot("/admin/pages/users/users"); },
  goSettings() { navigateAdminRoot("/admin/pages/settings/settings"); }
});
