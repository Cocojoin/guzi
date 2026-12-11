const productsRepository = require("../../../../utils/productsRepository");
const dataAccessService = require("../../../../utils/dataAccessService");
const usersRepository = require("../../../../utils/usersRepository");
const { ensureCloudImages } = require("../../../../utils/cloudFile");
const { addOperationLog, formatFailureContext } = require("../../../../utils/adminSettings");
const { debounce } = require("../../../../utils/debounce");
const { listIpGroups } = require("../../../../utils/ipGroupsRepository");

const TYPE_OPTIONS = ["小卡", "吧唧", "镭射票", "自定义"];
const RECENT_OWNER_STORAGE_KEY = "admin_goods_upload_recent_owners";
const RECENT_OWNER_LIMIT = 5;
const PRODUCT_SAVE_MAX_RETRIES = 2;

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
    copyPopupVisible: false,
    copyLoading: false,
    copySearchKeyword: "",
    copyProducts: [],
    filteredCopyProducts: [],
    pendingCopyProductId: "",
    copyHasMore: false,
    copyLoadingMore: false,
    copyError: false,
    typeOptions: TYPE_OPTIONS,
    submitting: false
  },

  onLoad() {
    this.handleSubmit = debounce(this.handleSubmit.bind(this), 800);
    this.goBack = debounce(this.goBack.bind(this), 500);
    this.choosePhoto = debounce(this.choosePhoto.bind(this), 500);
  },

  async onShow() {
    try {
      // 寄售用户和 IP 是页面可操作的首要数据，不要被商品编号生成拖住。
      const [usersResult, ipGroupsResult] = await Promise.allSettled([
        usersRepository.listConsignmentUsers(),
        listIpGroups()
      ]);
      const consignmentUsers = usersResult.status === "fulfilled" ? usersResult.value : [];
      const ipGroups = ipGroupsResult.status === "fulfilled" ? ipGroupsResult.value : [];
      const ownerOptionList = [];
      const ownerUserMap = {};
      consignmentUsers.forEach((item) => {
        const nickname = String(item.nickname || "").trim();
        if (!nickname || ownerUserMap[nickname]) {
          return;
        }
        ownerUserMap[nickname] = item._id;
        ownerOptionList.push({
          userId: item._id,
          nickname,
          avatarText: nickname.slice(0, 1).toUpperCase(),
          activeCount: 0,
          rateText: this.formatOwnerRate(item.platformRate)
        });
      });
      const ownerOptions = ownerOptionList.map((item) => item.nickname);
      const ipOptionList = (ipGroups || []).map((item) => ({
        name: item.name,
        initials: item.initials,
        goodsCount: Number(item.goodsCount || 0)
      }));
      this.setData({
        ownerOptions,
        ownerOptionList,
        filteredOwnerOptions: ownerOptionList,
        recentOwnerOptions: this.buildRecentOwnerOptions(ownerOptionList),
        ownerUserMap,
        ipOptionList,
        filteredIpOptions: ipOptionList
      });
      this.markInitialSnapshot();

      if (usersResult.status === "rejected") {
        wx.showToast({ title: "寄售用户加载失败", icon: "none" });
      }
      if (ipGroupsResult.status === "rejected") {
        wx.showToast({ title: "IP 加载失败", icon: "none" });
      }

      // 商品编号只在提交时使用，后台补齐，不阻塞下拉框首屏展示。
      productsRepository.buildNewProductId().then((nextId) => {
        this.setData({ "form.id": nextId });
      }).catch(() => {});

      // 商品库存统计不阻塞上传页首屏；后台加载后再补充数量。
      productsRepository.getAllProducts().then((allProducts) => {
        const statsMap = this.buildOwnerStatsMap(allProducts);
        const updated = this.data.ownerOptionList.map((item) => ({
          ...item,
          activeCount: statsMap[item.userId] || statsMap[item.nickname] || 0
        }));
        this.setData({ ownerOptionList: updated, filteredOwnerOptions: updated });
      }).catch(() => {});
    } catch (error) {
      this.setData({
        ownerOptions: [],
        ownerOptionList: [],
        filteredOwnerOptions: [],
        recentOwnerOptions: [],
        ipOptionList: [],
        filteredIpOptions: []
      });
    }
  },

  async openCopyPopup() {
    this._copyRequestVersion = (this._copyRequestVersion || 0) + 1;
    this.setData({
      copyPopupVisible: true,
      copyLoading: true,
      copyLoadingMore: false,
      copySearchKeyword: "",
      pendingCopyProductId: "",
      copyProducts: [],
      filteredCopyProducts: [],
      copyHasMore: false,
      copyError: false
    });
    await this.loadCopyProductPage(true);
  },

  closeCopyPopup() {
    clearTimeout(this._copySearchTimer);
    this._copyRequestVersion = (this._copyRequestVersion || 0) + 1;
    this.setData({ copyPopupVisible: false, copySearchKeyword: "", pendingCopyProductId: "" });
  },

  onCopySearchInput(event) {
    const keyword = String(event.detail.value || "").trim();
    this._copyRequestVersion = (this._copyRequestVersion || 0) + 1;
    this.setData({
      copySearchKeyword: keyword,
      copyProducts: [],
      filteredCopyProducts: [],
      copyHasMore: false,
      copyLoading: true,
      copyLoadingMore: false,
      copyError: false,
      pendingCopyProductId: ""
    });
    clearTimeout(this._copySearchTimer);
    this._copySearchTimer = setTimeout(() => this.loadCopyProductPage(true), 300);
  },

  async loadCopyProductPage(reset = false) {
    if (!this.data.copyPopupVisible) return;
    if (this._copyPageLoading) {
      if (reset) this._copyResetQueued = true;
      return;
    }
    if (!reset && (!this.data.copyHasMore || this.data.copyLoadingMore)) return;
    this._copyPageLoading = true;
    this._copyResetQueued = false;
    const requestVersion = this._copyRequestVersion || 0;
    const keyword = String(this.data.copySearchKeyword || "").trim();
    const offset = reset ? 0 : this.data.copyProducts.length;
    this.setData({
      copyLoading: reset,
      copyLoadingMore: !reset
    });
    try {
      const result = await Promise.race([
        dataAccessService.fetchCopyProducts({ offset, pageSize: 20, keyword }),
        new Promise((resolve, reject) => setTimeout(() => reject(new Error("商品列表加载超时")), 10000))
      ]);
      if (requestVersion !== (this._copyRequestVersion || 0) || !this.data.copyPopupVisible) return;
      const page = this.buildCopyProductOptions(result.items);
      const copyProducts = reset ? page : this.data.copyProducts.concat(page);
      this.setData({
        copyProducts,
        filteredCopyProducts: copyProducts,
        copyHasMore: result.hasMore === true,
        copyLoading: false,
        copyLoadingMore: false,
        copyError: false
      });
    } catch (error) {
      if (requestVersion !== (this._copyRequestVersion || 0) || !this.data.copyPopupVisible) return;
      this.setData({ copyLoading: false, copyLoadingMore: false, copyError: true });
      wx.showToast({ title: "商品列表加载失败，请重试", icon: "none" });
    } finally {
      this._copyPageLoading = false;
      if (this._copyResetQueued && this.data.copyPopupVisible) {
        this._copyResetQueued = false;
        this.loadCopyProductPage(true);
      }
    }
  },

  loadMoreCopyProducts() {
    this.loadCopyProductPage(false);
  },

  retryCopyProducts() {
    this.loadCopyProductPage(true);
  },

  buildCopyProductOptions(products) {
    return (Array.isArray(products) ? products : [])
      .filter((item) => item && item._id)
      .map((item) => {
        const firstImage = Array.isArray(item.images) ? String(item.images[0] || "") : "";
        // 复制列表只展示轻量图片地址，禁止把 base64 图片传入页面 setData。
        const coverImage = firstImage.indexOf("data:image/") === 0 ? "" : firstImage;
        const typeLabel = item.type === "自定义" ? (item.customType || "自定义") : (item.type || "小卡");
        return {
          _id: item._id,
          id: item.id || "",
          ip: item.ip || "",
          role: item.role || "",
          series: item.series || "",
          type: item.type || "",
          customType: item.customType || "",
          totalQuantity: item.totalQuantity == null ? "" : item.totalQuantity,
          price: item.price == null ? "" : item.price,
          coverImage,
          copyTitle: [item.role, item.series, typeLabel]
            .map((value) => String(value || "").trim())
            .filter(Boolean)
            .join("") || "未命名商品",
          typeLabel
        };
      });
  },

  selectCopyProduct(event) {
    this.setData({ pendingCopyProductId: String(event.currentTarget.dataset.id || "") });
  },

  async confirmCopyProduct() {
    let product = this.data.copyProducts.find((item) => String(item._id) === this.data.pendingCopyProductId);
    if (!product) return wx.showToast({ title: "请选择商品", icon: "none" });
    wx.showLoading({ title: "正在读取商品", mask: true });
    try {
      const fullProduct = await dataAccessService.getDocById("products", product._id);
      product = fullProduct || product;
    } catch (error) {
      wx.hideLoading();
      return wx.showToast({ title: "商品读取失败，请重试", icon: "none" });
    }
    wx.hideLoading();
    const images = Array.isArray(product.images) ? product.images.slice() : [];
    this.setData({
      "form.images": images,
      "form.owner": "",
      "form.role": product.role || "",
      "form.series": product.series || "",
      "form.ip": product.ip || "",
      "form.type": product.type || "小卡",
      "form.customType": product.customType || "",
      "form.totalQuantity": String(product.totalQuantity || "1"),
      "form.price": product.price == null ? "" : String(product.price),
      "form.quality": product.quality || "flaw",
      "form.purchaseRecord": product.purchaseRecord || "有",
      "form.status": "down",
      typeIndex: Math.max(0, TYPE_OPTIONS.indexOf(product.type)),
      errors: {},
      copyPopupVisible: false,
      copySearchKeyword: "",
      pendingCopyProductId: ""
    });
    this.markInitialSnapshot();
    wx.showToast({ title: "商品信息已复制", icon: "success" });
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
    this.setData({
      pendingSelectedOwner: owner
    });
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

  openIpPopup() {
    this.setData({
      ipPopupVisible: true,
      ipSearchKeyword: "",
      filteredIpOptions: this.data.ipOptionList,
      pendingSelectedIp: this.data.form.ip || ""
    });
  },

  closeIpPopup() {
    this.setData({
      ipPopupVisible: false,
      ipSearchKeyword: "",
      filteredIpOptions: this.data.ipOptionList,
      pendingSelectedIp: ""
    });
  },

  onIpSearchInput(event) {
    const keyword = String(event.detail.value || "").trim().toLowerCase();
    this.setData({
      ipSearchKeyword: keyword,
      filteredIpOptions: keyword
        ? this.data.ipOptionList.filter((item) => item.name.toLowerCase().includes(keyword))
        : this.data.ipOptionList
    });
  },

  selectIpCandidate(event) {
    this.setData({ pendingSelectedIp: String(event.currentTarget.dataset.ip || "").trim() });
  },

  confirmIpSelection() {
    const ip = String(this.data.pendingSelectedIp || "").trim();
    if (!ip) return wx.showToast({ title: "请选择 IP", icon: "none" });
    if (!this.data.ipOptionList.some((item) => item.name === ip)) {
      return wx.showToast({ title: "IP 已不存在，请刷新后重试", icon: "none" });
    }
    this.setData({
      "form.ip": ip,
      "errors.ip": "",
      ipPopupVisible: false,
      ipSearchKeyword: "",
      filteredIpOptions: this.data.ipOptionList,
      pendingSelectedIp: ""
    });
  },

  goIpManagement() {
    wx.navigateTo({ url: "/admin/pages/settings/ip-groups/ip-groups" });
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

  async createProductWithRetry(payload) {
    let lastError = null;

    for (let attempt = 0; attempt < PRODUCT_SAVE_MAX_RETRIES; attempt += 1) {
      try {
        await productsRepository.createProduct(payload);
        return payload.id;
      } catch (error) {
        lastError = error;
        const message = String((error && (error.userMessage || error.errMsg || error.message)) || "");
        if (!/数据重复|duplicate/i.test(message) || attempt === PRODUCT_SAVE_MAX_RETRIES - 1) {
          throw error;
        }

        const nextId = await productsRepository.buildNewProductId();
        payload.id = nextId;
        await new Promise((resolve) => {
          this.setData({ "form.id": nextId }, resolve);
        });
      }
    }

    throw lastError || new Error("商品保存失败");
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
      errors.ip = "请选择 IP";
    } else if (!this.data.ipOptionList.some((item) => item.name === form.ip)) {
      errors.ip = "请选择有效 IP";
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

    // 创建商品
    this.setData({ submitting: true });
    let submitStage = "upload_images";
    let productId = String(form.id || "").trim();
    let savedProductId = productId;
    try {
      if (!productId) {
        productId = await productsRepository.buildNewProductId();
        this.setData({ "form.id": productId });
      }
      const cloudImages = await ensureCloudImages(form.images, "products");
      submitStage = "save_product";
      savedProductId = await this.createProductWithRetry({
        id: productId,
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
      await addOperationLog({
        title: "新增商品",
        target: savedProductId,
        type: "商品",
        note: `${form.owner} · ${form.role} · ${form.series}`
      });
      wx.showToast({
        title: "上传成功",
        icon: "success"
      });
      setTimeout(() => {
        if (options.fromBack) {
          this.doNavigateBack();
          return;
        }
        wx.reLaunch({
          url: "/admin/pages/goods/list/list"
        });
      }, 500);
    } catch (error) {
      const stageLabelMap = {
        upload_images: "图片上传失败",
        save_product: "商品保存失败"
      };
      const errorMessage = String(
        (error && (error.userMessage || error.errMsg || error.message))
        || stageLabelMap[submitStage]
        || "上传失败，请重试"
      );
      console.error("单个商品上传失败：", {
        stage: submitStage,
        message: errorMessage,
        error
      });
      await addOperationLog({
        title: "新增商品",
        target: savedProductId || form.id || "未生成编号",
        type: "商品",
        note: formatFailureContext(error, `${form.owner || "未选寄售人"} · ${form.role || "未填角色"}`),
        success: false
      });
      wx.showModal({
        title: stageLabelMap[submitStage] || "上传失败",
        content: errorMessage.slice(0, 120),
        showCancel: false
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
