const productsRepository = require("../../../../utils/productsRepository");
const usersRepository = require("../../../../utils/usersRepository");
const { ensureCloudImages } = require("../../../../utils/cloudFile");
const { addOperationLog, formatFailureContext } = require("../../../../utils/adminSettings");
const { normalizeIpName, listIpGroups } = require("../../../../utils/ipGroupsRepository");

const TYPE_OPTIONS = ["小卡", "吧唧", "镭射票", "自定义"];
const RECENT_OWNER_STORAGE_KEY = "admin_goods_upload_recent_owners";
const RECENT_OWNER_LIMIT = 5;

Page({
  data: {
    form: {
      id: "",
      owner: "",
      role: "",
      series: "",
      ip: "",
      type: "小卡",
      customType: "",
      totalQuantity: "1",
      price: "",
      quality: "flaw",
      purchaseRecord: "有",
      status: "down",
      remark: "",
      images: []
    },
    errors: {},
    draggingPhotoIndex: -1,
    activeDropdown: "",
    typeIndex: 0,
    ownerIndex: 0,
    ownerOptions: [],
    ownerOptionList: [],
    filteredOwnerOptions: [],
    recentOwnerOptions: [],
    ownerUserMap: {},
    ownerSearchKeyword: "",
    ownerPopupVisible: false,
    pendingSelectedOwner: "",
    ipOptionList: [],
    filteredIpOptions: [],
    ipSearchKeyword: "",
    ipPopupVisible: false,
    pendingSelectedIp: "",
    typeOptions: TYPE_OPTIONS,
    originalIp: "",
    submitting: false
  },

  async onLoad(options) {
    const productId = options.id;
    if (!productId) {
      wx.showToast({ title: "商品ID不能为空", icon: "none" });
      wx.navigateBack();
      return;
    }

    try {
      const [product, consignmentUsers, allProducts, ipGroups] = await Promise.all([
        productsRepository.getProductById(productId),
        usersRepository.listConsignmentUsers(),
        productsRepository.getAllProducts(),
        listIpGroups()
      ]);
      if (!product) {
        wx.showToast({ title: "商品不存在", icon: "none" });
        wx.navigateBack();
        return;
      }

      const ownerStatsMap = this.buildOwnerStatsMap(allProducts);
      const ownerOptionList = [];
      const ownerUserMap = {};
      const ownerNameByUserId = {};
      consignmentUsers.forEach((item) => {
        const nickname = String(item.nickname || "").trim();
        if (!nickname || ownerUserMap[nickname]) {
          return;
        }
        ownerNameByUserId[String(item._id || "").trim()] = nickname;
        ownerUserMap[nickname] = item._id;
        ownerOptionList.push({
          userId: item._id,
          nickname,
          avatarText: nickname.slice(0, 1).toUpperCase(),
          activeCount: ownerStatsMap[item._id] || ownerStatsMap[nickname] || 0,
          rateText: this.formatOwnerRate(item.platformRate)
        });
      });
      const ownerOptions = ownerOptionList.map((item) => item.nickname);
      const owner = ownerNameByUserId[String(product.ownerUserId || "").trim()]
        || String(product.owner || "").trim();
      const ownerIndex = Math.max(0, ownerOptions.indexOf(owner));
      const typeIndex = TYPE_OPTIONS.indexOf(product.type) >= 0 ? TYPE_OPTIONS.indexOf(product.type) : 0;
      const ipOptionList = (ipGroups || []).map((item) => ({ name: item.name, initials: item.initials, goodsCount: Number(item.goodsCount || 0) }));

      this.setData({
        ownerOptions,
        ownerOptionList,
        filteredOwnerOptions: ownerOptionList,
        recentOwnerOptions: this.buildRecentOwnerOptions(ownerOptionList),
        ownerUserMap,
        ipOptionList,
        filteredIpOptions: ipOptionList,
        ownerIndex,
        typeIndex,
        form: {
          id: product.id || product._id,
          owner,
          role: product.role,
          series: product.series,
          ip: product.ip,
          type: product.type,
          customType: product.customType || "",
          totalQuantity: String(product.totalQuantity),
          price: String(product.price),
          quality: product.quality,
          purchaseRecord: product.purchaseRecord,
          status: product.status,
          remark: product.remark || "",
          images: product.images || []
        },
        originalIp: normalizeIpName(product.ip)
      });
      this.markInitialSnapshot();
    } catch (error) {
      wx.showToast({ title: "加载失败，请重试", icon: "none" });
    }
  },

  buildOwnerStatsMap(products) {
    const statsMap = {};
    (products || []).forEach((item) => {
      const remainingCount = Math.max(
        0,
        Number(item.totalQuantity || 0) - Number(item.soldCount || 0) - Number(item.settledCount || 0)
      );
      if (!remainingCount) {
        return;
      }
      const userIdKey = String(item.ownerUserId || "").trim();
      const nicknameKey = String(item.owner || "").trim();
      if (userIdKey) {
        statsMap[userIdKey] = (statsMap[userIdKey] || 0) + remainingCount;
      }
      if (nicknameKey) {
        statsMap[nicknameKey] = (statsMap[nicknameKey] || 0) + remainingCount;
      }
    });
    return statsMap;
  },

  formatOwnerRate(rate) {
    const value = Number(rate);
    if (!Number.isFinite(value) || value < 0) {
      return "";
    }
    return `抽成 ${Math.round(value * 100)}%`;
  },

  openIpPopup() {
    this.setData({ ipPopupVisible: true, ipSearchKeyword: "", filteredIpOptions: this.data.ipOptionList, pendingSelectedIp: this.data.form.ip || "" });
  },
  closeIpPopup() {
    this.setData({ ipPopupVisible: false, ipSearchKeyword: "", filteredIpOptions: this.data.ipOptionList, pendingSelectedIp: "" });
  },
  onIpSearchInput(event) {
    const keyword = String(event.detail.value || "").trim().toLowerCase();
    this.setData({ ipSearchKeyword: keyword, filteredIpOptions: keyword ? this.data.ipOptionList.filter((item) => item.name.toLowerCase().includes(keyword)) : this.data.ipOptionList });
  },
  selectIpCandidate(event) {
    this.setData({ pendingSelectedIp: String(event.currentTarget.dataset.ip || "").trim() });
  },
  confirmIpSelection() {
    const ip = String(this.data.pendingSelectedIp || "").trim();
    if (!ip) return wx.showToast({ title: "请选择 IP", icon: "none" });
    this.setData({ "form.ip": ip, "errors.ip": "", ipPopupVisible: false, ipSearchKeyword: "", filteredIpOptions: this.data.ipOptionList, pendingSelectedIp: "" });
  },

  getRecentOwnerIds() {
    try {
      const value = wx.getStorageSync(RECENT_OWNER_STORAGE_KEY);
      return Array.isArray(value) ? value.map((item) => String(item || "").trim()).filter(Boolean) : [];
    } catch (error) {
      return [];
    }
  },

  buildRecentOwnerOptions(ownerOptionList) {
    const ownerMap = new Map((ownerOptionList || []).map((item) => [item.userId, item]));
    return this.getRecentOwnerIds()
      .map((userId) => ownerMap.get(userId))
      .filter(Boolean)
      .slice(0, RECENT_OWNER_LIMIT);
  },

  updateRecentOwners(userId) {
    const normalizedUserId = String(userId || "").trim();
    if (!normalizedUserId) {
      return;
    }
    const nextRecentIds = [normalizedUserId]
      .concat(this.getRecentOwnerIds().filter((item) => item !== normalizedUserId))
      .slice(0, RECENT_OWNER_LIMIT);
    try {
      wx.setStorageSync(RECENT_OWNER_STORAGE_KEY, nextRecentIds);
    } catch (error) {
      return;
    }
    this.setData({
      recentOwnerOptions: this.buildRecentOwnerOptions(this.data.ownerOptionList)
    });
  },

  buildDirtySnapshot() {
    const { form } = this.data;
    return JSON.stringify({
      owner: form.owner,
      role: form.role,
      series: form.series,
      ip: form.ip,
      type: form.type,
      customType: form.customType,
      totalQuantity: form.totalQuantity,
      price: form.price,
      quality: form.quality,
      purchaseRecord: form.purchaseRecord,
      status: form.status,
      remark: form.remark,
      images: form.images || []
    });
  },

  markInitialSnapshot() {
    this.initialSnapshot = this.buildDirtySnapshot();
  },

  hasUnsavedChanges() {
    return !!this.initialSnapshot && this.buildDirtySnapshot() !== this.initialSnapshot;
  },

  doNavigateBack() {
    wx.navigateBack({
      fail: () => {
        wx.reLaunch({
          url: "/admin/pages/goods/list/list"
        });
      }
    });
  },

  onFieldInput(event) {
    const { field } = event.currentTarget.dataset;
    this.setData({
      [`form.${field}`]: event.detail.value,
      [`errors.${field}`]: ""
    });
  },

  openOwnerPopup() {
    if (!this.data.ownerOptionList.length) {
      wx.showToast({ title: "请先在用户管理中配置寄售用户", icon: "none" });
      return;
    }
    this.setData({
      ownerPopupVisible: true,
      ownerSearchKeyword: "",
      filteredOwnerOptions: this.data.ownerOptionList,
      recentOwnerOptions: this.buildRecentOwnerOptions(this.data.ownerOptionList),
      pendingSelectedOwner: this.data.form.owner || this.data.pendingSelectedOwner || ""
    });
  },

  closeOwnerPopup() {
    this.setData({
      ownerPopupVisible: false,
      ownerSearchKeyword: "",
      filteredOwnerOptions: this.data.ownerOptionList,
      pendingSelectedOwner: ""
    });
  },

  onOwnerSearchInput(event) {
    const keyword = String(event.detail.value || "").trim();
    const filteredOwnerOptions = keyword
      ? this.data.ownerOptionList.filter((item) => item.nickname.toLowerCase().includes(keyword.toLowerCase()))
      : this.data.ownerOptionList;
    this.setData({
      ownerSearchKeyword: keyword,
      filteredOwnerOptions
    });
  },

  selectOwnerCandidate(event) {
    const owner = String(event.currentTarget.dataset.owner || "").trim();
    this.setData({ pendingSelectedOwner: owner });
  },

  confirmOwnerSelection() {
    const owner = String(this.data.pendingSelectedOwner || "").trim();
    if (!owner) {
      wx.showToast({ title: "请选择寄售用户", icon: "none" });
      return;
    }
    const ownerIndex = this.data.ownerOptions.indexOf(owner);
    const ownerUserId = this.data.ownerUserMap[owner] || "";
    this.setData({
      ownerIndex: ownerIndex >= 0 ? ownerIndex : 0,
      "form.owner": owner,
      "errors.owner": "",
      ownerPopupVisible: false,
      ownerSearchKeyword: "",
      filteredOwnerOptions: this.data.ownerOptionList,
      pendingSelectedOwner: ""
    });
    this.updateRecentOwners(ownerUserId);
  },

  toggleDropdown(event) {
    const key = event.currentTarget.dataset.key;
    this.setData({
      activeDropdown: this.data.activeDropdown === key ? "" : key
    });
  },

  closeDropdown() {
    this.setData({ activeDropdown: "" });
  },

  onTypeSelect(event) {
    const type = event.currentTarget.dataset.value;
    const typeIndex = TYPE_OPTIONS.indexOf(type);
    this.setData({
      typeIndex,
      "form.type": type,
      "errors.customType": "",
      activeDropdown: ""
    });
  },

  chooseQuality(event) {
    this.setData({
      "form.quality": event.currentTarget.dataset.value
    });
  },

  choosePurchaseRecord(event) {
    this.setData({
      "form.purchaseRecord": event.currentTarget.dataset.value
    });
  },

  chooseStatus(event) {
    this.setData({
      "form.status": event.currentTarget.dataset.value
    });
  },

  // ===== 照片相关 =====
  choosePhoto() {
    const remaining = 9 - this.data.form.images.length;
    if (remaining <= 0) {
      wx.showToast({ title: "最多上传 9 张照片", icon: "none" });
      return;
    }
    wx.chooseMedia({
      count: remaining,
      mediaType: ["image"],
      sizeType: ["compressed"],
      sourceType: ["album", "camera"],
      success: (res) => {
        const valid = [];
        let rejected = 0;
        (res.tempFiles || []).forEach((file) => {
          if (file.size && file.size > 5 * 1024 * 1024) {
            rejected += 1;
            return;
          }
          valid.push(file.tempFilePath);
        });

        if (rejected) {
          wx.showToast({
            title: `已过滤 ${rejected} 张超过 5M 的图片`,
            icon: "none"
          });
        }

        const images = this.data.form.images.concat(valid).slice(0, 9);
        this.setData({
          "form.images": images,
          "errors.images": ""
        });
      }
    });
  },

  previewImage(event) {
    if (this._suppressPhotoPreview) return;
    const { index } = event.currentTarget.dataset;
    wx.previewImage({
      current: this.data.form.images[index],
      urls: this.data.form.images
    });
  },

  deletePhoto(event) {
    const { index } = event.currentTarget.dataset;
    const images = this.data.form.images.filter((_, i) => i !== index);
    this.setData({ "form.images": images });
  },

  onPhotoActionSheet(event) {
    const { index } = event.currentTarget.dataset;
    const itemList = ["删除"];
    if (index > 0) {
      itemList.push("设为封面");
    }
    wx.showActionSheet({
      itemList,
      success: (res) => {
        const action = itemList[res.tapIndex];
        if (action === "删除") {
          const images = this.data.form.images.filter((_, i) => i !== index);
          this.setData({ "form.images": images });
        } else if (action === "设为封面") {
          const images = this.data.form.images.slice();
          const [moved] = images.splice(index, 1);
          images.unshift(moved);
          this.setData({ "form.images": images });
        }
      }
    });
  },

  onPhotoLongPress(event) {
    this.startPhotoDrag(event);
  },

  startPhotoDrag(event) {
    const index = Number(event.currentTarget.dataset.index);
    if (!Number.isInteger(index)) return;
    this._suppressPhotoPreview = true;
    this.setData({ draggingPhotoIndex: index });
    wx.createSelectorQuery().in(this).selectAll(".photo-item--image").boundingClientRect((rects) => {
      this._photoDragRects = Array.isArray(rects) ? rects : [];
    }).exec();
    if (wx.vibrateShort) wx.vibrateShort({ type: "light" });
  },

  onPhotoTouchMove(event) {
    const fromIndex = Number(this.data.draggingPhotoIndex);
    const touch = event.touches && event.touches[0];
    const rects = this._photoDragRects || [];
    if (fromIndex < 0 || !touch || !rects.length) return;
    const targetIndex = rects.findIndex((rect) => touch.clientX >= rect.left && touch.clientX <= rect.right && touch.clientY >= rect.top && touch.clientY <= rect.bottom);
    if (targetIndex < 0 || targetIndex === fromIndex || targetIndex >= this.data.form.images.length) return;
    const images = this.data.form.images.slice();
    const [moved] = images.splice(fromIndex, 1);
    images.splice(targetIndex, 0, moved);
    this.setData({ "form.images": images, draggingPhotoIndex: targetIndex });
  },

  onPhotoTouchEnd() {
    if (Number(this.data.draggingPhotoIndex) < 0) return;
    this._photoDragRects = null;
    this.setData({ draggingPhotoIndex: -1 });
    setTimeout(() => { this._suppressPhotoPreview = false; }, 300);
  },

  // ===== 提交 =====
  async handleSubmit(options = {}) {
    if (this.data.submitting) {
      return;
    }

    const form = this.data.form;

    // 手动校验
    const errors = {};

    // 照片
    if (!form.images || form.images.length === 0) {
      errors.images = "请上传商品照片";
    }

    // 寄售用户
    if (!form.owner) {
      errors.owner = "请选择寄售用户";
    } else if (!this.data.ownerOptions.includes(form.owner)) {
      errors.owner = "请选择有效寄售用户";
    }

    // IP
    if (!form.ip) {
      errors.ip = "请填写 IP";
    } else if (form.ip.length > 30) {
      errors.ip = "IP 字数不能超过 30 个";
    }

    // 系列
    if (!form.series) {
      errors.series = "请填写系列";
    } else if (form.series.length > 30) {
      errors.series = "系列字数不能超过 30 个";
    }

    // 角色
    if (!form.role) {
      errors.role = "请填写角色";
    } else if (form.role.length > 30) {
      errors.role = "角色字数不能超过 30 个";
    }

    // 自定义类型
    if (form.type === "自定义" && !form.customType) {
      errors.customType = "请填写自定义类型";
    } else if (form.type === "自定义" && form.customType.length > 30) {
      errors.customType = "自定义类型字数不能超过 30 个";
    }

    // 数量
    if (!form.totalQuantity) {
      errors.totalQuantity = "请填写数量";
    } else if (Number(form.totalQuantity) <= 0) {
      errors.totalQuantity = "数量必须大于 0";
    }

    // 价格
    if (!form.price) {
      errors.price = "请填写价格";
    } else if (Number(form.price) <= 0) {
      errors.price = "价格必须大于 0";
    }

    // 购买记录
    if (!form.purchaseRecord) {
      errors.purchaseRecord = "请选择是否有购买记录";
    }

    // 备注
    if (form.remark && form.remark.length > 200) {
      errors.remark = "备注字数不能超过 200 个";
    }

    this.setData({ errors });

    if (Object.keys(errors).length > 0) {
      const firstError = Object.values(errors)[0];
      wx.showToast({ title: firstError, icon: "none" });
      return;
    }

    // 更新商品
    try {
      this.setData({ submitting: true });
      const cloudImages = await ensureCloudImages(form.images, "products");
      const updatedProduct = await productsRepository.updateProduct(form.id, {
        ownerUserId: this.data.ownerUserMap[form.owner] || "",
        owner: form.owner,
        role: form.role,
        series: form.series,
        ip: form.ip,
        type: form.type,
        customType: form.customType,
        totalQuantity: Number(form.totalQuantity),
        price: Number(form.price),
        quality: form.quality,
        purchaseRecord: form.purchaseRecord,
        status: form.status,
        remark: form.remark,
        images: cloudImages,
        links: []
      });
      if (!updatedProduct) {
        throw new Error("商品记录不存在或商品 ID 无效");
      }
      await addOperationLog({
        title: "编辑商品",
        target: form.id,
        type: "商品",
        note: `${form.owner} · ${form.role} · ${form.series}`
      });
      const previousIp = normalizeIpName(this.data.originalIp);
      const nextIp = normalizeIpName(form.ip);
      if (previousIp !== nextIp) {
        await addOperationLog({
          title: "商品编辑导致 IP 迁移",
          target: form.id,
          type: "IP管理",
          note: `${previousIp || "未分配"} → ${nextIp || "未分配"}`
        });
      }

      wx.showToast({
        title: "保存成功",
        icon: "success"
      });
      this.setData({
        originalIp: nextIp
      });
      this.markInitialSnapshot();
      setTimeout(() => {
        if (options.fromBack) {
          this.doNavigateBack();
          return;
        }
        wx.navigateBack();
      }, 500);
    } catch (error) {
      await addOperationLog({
        title: "编辑商品",
        target: form.id || "未知商品",
        type: "商品",
        note: formatFailureContext(error, `${form.owner || "未选寄售人"} · ${form.role || "未填角色"}`),
        success: false
      });
      wx.showToast({
        title: "保存失败，请重试",
        icon: "none"
      });
    } finally {
      this.setData({ submitting: false });
    }
  },

  goBack() {
    if (!this.hasUnsavedChanges()) {
      this.doNavigateBack();
      return;
    }

    wx.showModal({
      title: "内容已变更",
      content: "当前页面内容已修改，是否保存后返回？",
      confirmText: "保存",
      cancelText: "不保存",
      success: ({ confirm, cancel }) => {
        if (confirm) {
          this.handleSubmit({ fromBack: true });
          return;
        }
        if (cancel) {
          this.doNavigateBack();
        }
      }
    });
  }
});
