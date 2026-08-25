const session = require("../../utils/session");

Page({
  data: {
    adLoaded: false,
    showAd: true,
    skipCountdown: 5
  },

  onLoad() {
    this.fallbackTimer = setTimeout(() => {
      console.error("启动广告等待超时");
      this.enterMiniProgram();
    }, 3000);
  },

  adLoad() {
    console.log("启动原生模板广告加载成功");
    clearTimeout(this.fallbackTimer);
    this.setData({ adLoaded: true, skipCountdown: 5 });
    clearInterval(this.skipTimer);
    this.skipTimer = setInterval(() => {
      const skipCountdown = this.data.skipCountdown - 1;
      if (skipCountdown <= 0) {
        clearInterval(this.skipTimer);
        this.enterMiniProgram();
        return;
      }
      this.setData({ skipCountdown });
    }, 1000);
  },

  adError(error) {
    console.error("启动原生模板广告加载失败", error);
    this.enterMiniProgram();
  },

  adClose() {
    console.log("启动原生模板广告关闭");
    this.enterMiniProgram();
  },

  enterMiniProgram() {
    if (this.hasEnteredMiniProgram) {
      return;
    }

    this.hasEnteredMiniProgram = true;
    clearInterval(this.skipTimer);
    clearTimeout(this.fallbackTimer);
    const currentSession = session.getSession();
    const targetUrl = currentSession
      ? session.getHomePathByRole(currentSession.role)
      : "/auth/pages/login/login";

    this.setData({ showAd: false, adLoaded: false }, () => {
      this.routeTimer = setTimeout(() => {
        wx.reLaunch({ url: targetUrl });
      }, 100);
    });
  },

  onUnload() {
    clearInterval(this.skipTimer);
    clearTimeout(this.fallbackTimer);
    clearTimeout(this.routeTimer);
  }
});
