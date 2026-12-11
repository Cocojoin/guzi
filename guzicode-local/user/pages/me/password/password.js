const session = require("../../../../utils/session");
const authService = require("../../../../utils/authService");
const { debounce } = require("../../../../utils/debounce");

function isValidPassword(value) {
  return /^(?=.*[A-Za-z])(?=.*\d)[A-Za-z\d]{6,20}$/.test(String(value || ""));
}

Page({
  data: {
    form: {
      oldPassword: "",
      newPassword: "",
      confirmPassword: ""
    },
    submitting: false,
    errors: {
      oldPassword: "",
      newPassword: "",
      confirmPassword: ""
    },
    visible: {
      oldPassword: false,
      newPassword: false,
      confirmPassword: false
    },
    canSubmit: false,
    mode: "modify",
    pageReady: false
  },

  async onLoad() {
    const current = session.getSession();
    if (!current) {
      wx.reLaunch({ url: "/auth/pages/entry/entry" });
      return;
    }
    try {
      const usersRepository = require("../../../../utils/usersRepository");
      const user = await usersRepository.getUserById(current.userId);
      const mode = user && user.hasPassword ? "modify" : "set";
      this.setData({ mode, pageReady: true });
      wx.setNavigationBarTitle({ title: mode === "set" ? "设置密码" : "修改密码" });
    } catch (error) {
      wx.showToast({ title: "账号信息加载失败", icon: "none" });
      wx.navigateBack();
    }
  },

  onFieldInput(event) {
    const { field } = event.currentTarget.dataset;
    this.setData({ [`form.${field}`]: event.detail.value }, () => {
      this.validateFields();
    });
  },

  toggleVisible(event) {
    const { field } = event.currentTarget.dataset;
    this.setData({ [`visible.${field}`]: !this.data.visible[field] });
  },

  validate() {
    const { oldPassword, newPassword, confirmPassword } = this.data.form;
    if (this.data.mode === "modify" && !oldPassword) return "请输入原密码";
    if (!newPassword) return "请输入新密码";
    if (!isValidPassword(newPassword)) return "密码需为6-20位，且包含字母和数字";
    if (this.data.mode === "modify" && newPassword === oldPassword) return "新密码不能与原密码相同";
    if (!confirmPassword) return "请再次输入新密码";
    if (confirmPassword !== newPassword) return "两次输入的新密码不一致";
    return "";
  },

  validateFields() {
    const { oldPassword, newPassword, confirmPassword } = this.data.form;
    const errors = {
      oldPassword: oldPassword ? "" : "",
      newPassword: "",
      confirmPassword: ""
    };

    if (newPassword && !isValidPassword(newPassword)) {
      errors.newPassword = "密码需为6-20位，且包含字母和数字";
    } else if (this.data.mode === "modify" && newPassword && newPassword === oldPassword) {
      errors.newPassword = "新密码不能与原密码相同";
    }

    if (confirmPassword && confirmPassword !== newPassword) {
      errors.confirmPassword = "两次输入的新密码不一致";
    }

    const canSubmit = Boolean(
      (this.data.mode === "set" || oldPassword) &&
      newPassword &&
      confirmPassword &&
      !errors.newPassword &&
      !errors.confirmPassword &&
      newPassword === confirmPassword &&
      (this.data.mode === "set" || newPassword !== oldPassword) &&
      isValidPassword(newPassword)
    );

    this.setData({ errors, canSubmit });
  },

  async submit() {
    if (this.data.submitting) return;
    const message = this.validate();
    if (message) {
      this.validateFields();
      wx.showToast({ title: message, icon: "none" });
      return;
    }

    const current = session.getSession();
    if (!current) {
      wx.reLaunch({ url: "/auth/pages/entry/entry" });
      return;
    }

    this.setData({ submitting: true });
    try {
      if (this.data.mode === "set") {
        await authService.setPassword(current.userId, this.data.form.newPassword);
        wx.showToast({ title: "密码设置成功", icon: "success" });
        setTimeout(() => wx.navigateBack(), 600);
      } else {
        await authService.changePassword(current.userId, this.data.form.oldPassword, this.data.form.newPassword);
        session.clearSession();
        wx.showToast({ title: "密码修改成功", icon: "success" });
        setTimeout(() => wx.reLaunch({ url: "/auth/pages/entry/entry" }), 600);
      }
    } catch (error) {
      wx.showToast({ title: (error && error.message) || (error && error.userMessage) || "修改失败，请稍后重试", icon: "none" });
      this.setData({ submitting: false });
    }
  },

  goBack() {
    wx.navigateBack();
  }
});
