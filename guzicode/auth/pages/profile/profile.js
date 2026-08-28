const authService = require("../../../utils/authService");
const session = require("../../../utils/session");
const { getPostLoginUrl, normalizeAuthRedirect, withAuthRedirect } = require("../../../utils/authRedirect");

function getAvatarText(nickname, account) {
  const preferred = String(nickname || "").trim() || String(account || "").trim();
  return preferred ? preferred.slice(0, 1) : "☺";
}

function validateNickname(value) {
  if (!value) {
    return "请输入昵称";
  }

  if (!/^[\u4e00-\u9fa5A-Za-z0-9]+$/.test(value)) {
    return "昵称仅支持中文、英文或数字";
  }

  if (value.length > 12) {
    return "昵称不能超过12个字";
  }

  return "";
}

Page({
  data: {
    avatarText: "☺",
    nickname: "",
    errors: {
      nickname: ""
    },
    submitting: false,
    pageTitle: "填写资料",
    pageSubtitle: "还差一步，就可以开始逛啦",
    redirectUrl: ""
  },

  onLoad(options = {}) {
    this.isWechatOnboarding = options.source === "wechat";
    this.setData({ redirectUrl: normalizeAuthRedirect(options.redirect) });
    if (this.isWechatOnboarding) {
      this.setData({
        pageTitle: "设置昵称",
        pageSubtitle: "完成资料后，就可以开始逛啦"
      });
    }
  },

  onShow() {
    const current = session.getSession();
    if (!current) {
      wx.reLaunch({
        url: withAuthRedirect("/auth/pages/entry/entry", this.data.redirectUrl)
      });
      return;
    }

    if (!this.data.nickname) {
      const account = String(current.account || "").trim();
      const nickname = this.isWechatOnboarding ? "" : account;
      this.setData({
        nickname,
        avatarText: getAvatarText(nickname, this.isWechatOnboarding ? "" : account)
      });
    }
  },

  goBack() {
    const pages = getCurrentPages();
    const previousPage = pages.length > 1 ? pages[pages.length - 2] : null;
    const previousRoute = previousPage && previousPage.route ? previousPage.route : "";

    if (previousRoute === "auth/pages/register/register") {
      session.clearSession();
      wx.navigateBack({
        delta: 1,
        fail: () => {
          session.clearSession();
          wx.reLaunch({
            url: withAuthRedirect("/auth/pages/entry/entry", this.data.redirectUrl)
          });
        }
      });
      return;
    }

    session.clearSession();
    wx.reLaunch({
      url: withAuthRedirect("/auth/pages/entry/entry", this.data.redirectUrl)
    });
  },

  onNicknameInput(event) {
    const nickname = event.detail.value;
    const current = session.getSession();
    this.setData({
      nickname,
      avatarText: getAvatarText(nickname, current && current.account),
      "errors.nickname": ""
    });
  },

  onNicknameBlur() {
    this.setData({
      "errors.nickname": validateNickname(this.data.nickname)
    });
  },

  async handleSubmit() {
    const nicknameError = validateNickname(this.data.nickname);
    const current = session.getSession();
    const userId = current && current.userId;

    this.setData({
      "errors.nickname": nicknameError
    });

    if (nicknameError) {
      return;
    }

    if (!userId) {
      wx.showToast({
        title: "请先登录或注册",
        icon: "none"
      });
      return;
    }

    this.setData({ submitting: true });

    try {
      await authService.updateProfile(userId, this.data.nickname, "");

      session.setSession({
        userId: current.userId,
        account: current.account,
        role: current.role,
        profilePending: false
      });

      this.setData({
        submitting: false
      });
      wx.showToast({
        title: "资料保存成功",
        icon: "success"
      });
      setTimeout(() => {
        wx.reLaunch({
          url: getPostLoginUrl(current.role, this.data.redirectUrl, session.getHomePathByRole)
        });
      }, 400);
    } catch (error) {
      console.error("资料保存失败", error);
      const message = String((error && (error.userMessage || error.message)) || "").trim();
      const isNicknameError = error && (error.code === "NICKNAME_EXISTS" || error.code === "INVALID_NICKNAME");
      this.setData({
        submitting: false,
        "errors.nickname": isNicknameError ? message : this.data.errors.nickname
      });
      wx.showToast({
        title: isNicknameError ? message : "保存失败，请重试",
        icon: "none"
      });
    }
  }
});
