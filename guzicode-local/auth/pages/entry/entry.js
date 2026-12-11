const authService = require("../../../utils/authService");
const session = require("../../../utils/session");
const { buildShareAppMessage, buildShareTimeline, enableShareMenus } = require("../../../utils/share");
const { getPostLoginUrl, normalizeAuthRedirect, withAuthRedirect } = require("../../../utils/authRedirect");

Page({
  data: {
    wechatSubmitting: false,
    redirectUrl: ""
  },

  onLoad(options = {}) {
    this.setData({ redirectUrl: normalizeAuthRedirect(options.redirect) });
  },

  onShow() {
    const currentSession = session.getSession();
    if (currentSession) {
      wx.reLaunch({
        url: currentSession.profilePending
          ? withAuthRedirect("/auth/pages/profile/profile?source=wechat", this.data.redirectUrl)
          : getPostLoginUrl(currentSession.role, this.data.redirectUrl, session.getHomePathByRole)
      });
      return;
    }
    enableShareMenus();
  },

  async handleWechatLogin() {
    if (this.data.wechatSubmitting) {
      return;
    }

    this.setData({ wechatSubmitting: true });
    try {
      const { user, needsProfile } = await authService.wechatLogin();
      session.setSession({
        userId: user._id,
        account: user.account,
        role: user.role,
        profilePending: needsProfile
      });
      this.setData({ wechatSubmitting: false });

      if (needsProfile) {
        wx.navigateTo({
          url: withAuthRedirect("/auth/pages/profile/profile?source=wechat", this.data.redirectUrl)
        });
        return;
      }

      wx.showToast({
        title: "微信登录成功",
        icon: "success"
      });
      setTimeout(() => {
        wx.reLaunch({
          url: getPostLoginUrl(user.role, this.data.redirectUrl, session.getHomePathByRole)
        });
      }, 400);
    } catch (error) {
      console.error("微信授权登录失败", error);
      this.setData({ wechatSubmitting: false });
      wx.showToast({
        title: (error && (error.userMessage || error.message)) || "微信授权登录失败，请重试",
        icon: "none"
      });
    }
  },

  goAccountLogin() {
    if (this.data.wechatSubmitting) {
      return;
    }
    wx.navigateTo({
      url: withAuthRedirect("/auth/pages/login/login", this.data.redirectUrl)
    });
  },

  continueAsGuest() {
    if (this.data.wechatSubmitting) {
      return;
    }
    const pages = getCurrentPages();
    if (pages.length > 1) {
      wx.navigateBack({ delta: 1 });
      return;
    }
    wx.reLaunch({ url: "/user/pages/goods/list/list" });
  },

  onShareAppMessage() {
    return buildShareAppMessage({
      title: "谷圈星社 | 收集热爱，也让喜欢流转起来",
      path: "/auth/pages/entry/entry"
    });
  },

  onShareTimeline() {
    return buildShareTimeline({
      title: "谷圈星社 | 收集热爱，也让喜欢流转起来"
    });
  }
});
