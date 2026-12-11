const session = require("../../utils/session");

Page({
  onLoad() {
    this.routeTimer = setTimeout(() => {
      this.enterMiniProgram();
    }, 100);
  },

  enterMiniProgram() {
    if (this.hasEnteredMiniProgram) {
      return;
    }

    this.hasEnteredMiniProgram = true;
    clearTimeout(this.routeTimer);
    const currentSession = session.getSession();
    const targetUrl = currentSession
      ? (currentSession.profilePending
        ? "/auth/pages/profile/profile?source=wechat"
        : session.getHomePathByRole(currentSession.role))
      : "/user/pages/goods/list/list";

    wx.reLaunch({ url: targetUrl });
  },

  onUnload() {
    clearTimeout(this.routeTimer);
  }
});
