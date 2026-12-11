const productsRepository = require("../../../utils/productsRepository");
const { getRemainingCount, getTypeLabel } = require("../../../utils/productPresentation");
const session = require("../../../utils/session");
const { buildShareAppMessage, enableShareMenus } = require("../../../utils/share");

const PAGE_SIZE = 8;
const MAX_GROUPS = 120;
const CATEGORY_RULES = [
  { key: "all", label: "全部", match: () => true },
  { key: "badge", label: "吧唧", match: (value) => /吧唧|徽章|badge/i.test(value) },
  { key: "stand", label: "立牌", match: (value) => /立牌|亚克力砖/i.test(value) },
  { key: "paper", label: "色纸", match: (value) => /色纸|纸片/i.test(value) },
  { key: "pendant", label: "挂件", match: (value) => /挂件|挂饰|钥匙扣/i.test(value) },
  { key: "card", label: "卡片", match: (value) => /卡|票|拍立得|明信片/i.test(value) },
  { key: "other", label: "其他", match: () => false }
];

function normalize(value) {
  return String(value || "").trim().toLowerCase();
}

function buildGroupKey(product) {
  return [product.ip, product.series, getTypeLabel(product), product.role].map(normalize).join("|");
}

function resolveCategory(typeLabel) {
  const matched = CATEGORY_RULES.slice(1, -1).find((item) => item.match(typeLabel));
  return matched ? matched.key : "other";
}

function formatPrice(value) {
  const number = Math.max(0, Number(value || 0));
  return Number.isInteger(number) ? String(number) : number.toFixed(2).replace(/0+$/, "").replace(/\.$/, "");
}

function ellipsis(value, maxLength) {
  const text = String(value || "");
  return text.length > maxLength ? `${text.slice(0, Math.max(1, maxLength - 1))}…` : text;
}

function fitCanvasText(ctx, value, maxWidth) {
  const text = String(value || "");
  if (!text || ctx.measureText(text).width <= maxWidth) return text;
  const suffix = "…";
  let result = text;
  while (result && ctx.measureText(`${result}${suffix}`).width > maxWidth) {
    result = result.slice(0, -1);
  }
  return result ? `${result}${suffix}` : suffix;
}

function formatGeneratedAt(date = new Date()) {
  const pad = (value) => String(value).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

function buildSnapshotFingerprint(groups) {
  return groups.map((item) => `${item.key}:${item.quantity}:${item.price}`).join(";");
}

Page({
  data: {
    statusBarHeight: 20,
    navBarHeight: 44,
    contentPaddingTop: 64,
    scrollTop: 0,
    keyword: "",
    loading: false,
    loadError: "",
    generated: false,
    activeCategory: "all",
    categories: [],
    visibleProducts: [],
    totalQuantity: 0,
    totalStyles: 0,
    pageIndex: 0,
    pageCount: 1,
    pageText: "第1/1页",
    posterTitle: "在售谷子合集",
    generatedAt: "",
    posterPath: "",
    saving: false,
    canvasWidth: 750,
    canvasHeight: 1120,
    instructionsExpanded: true
  },

  onLoad(options = {}) {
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
    const keyword = decodeURIComponent(String(options.keyword || options.role || options.ip || ""));
    this.setData({ statusBarHeight, navBarHeight, contentPaddingTop: statusBarHeight + navBarHeight, keyword });
    this._allGroups = [];
    if (keyword) this.loadProducts(keyword);
    enableShareMenus();
  },

  async loadProducts(keyword = "") {
    this.resetPageScroll();
    this.setData({ loading: true, loadError: "" });
    try {
      const items = await productsRepository.getProductListProducts();
      const query = normalize(keyword);
      const candidates = (items || []).filter((item) => {
        if (item.status !== "up" || getRemainingCount(item) <= 0) return false;
        if (!query) return true;
        return [item.role, item.ip].some((value) => normalize(value).includes(query));
      });
      const groupMap = new Map();
      candidates.forEach((item) => {
        const key = buildGroupKey(item);
        const quantity = getRemainingCount(item);
        const typeLabel = getTypeLabel(item);
        const existing = groupMap.get(key);
        if (!existing) {
          groupMap.set(key, {
            key,
            role: String(item.role || ""),
            ip: String(item.ip || ""),
            series: String(item.series || ""),
            typeLabel,
            category: resolveCategory(typeLabel),
            quantity,
            price: Number(item.price || 0),
            coverImage: "",
            representatives: [{
              docId: item._id || "",
              updatedAt: item.updatedAt || item.createdAt || ""
            }]
          });
          return;
        }
        existing.quantity += quantity;
        existing.price = Math.max(existing.price, Number(item.price || 0));
        existing.representatives.push({ docId: item._id || "", updatedAt: item.updatedAt || item.createdAt || "" });
      });
      const groups = Array.from(groupMap.values()).sort((a, b) => b.quantity - a.quantity || b.price - a.price || a.series.localeCompare(b.series, "zh-Hans-CN"));
      if (groups.length > MAX_GROUPS) {
        this.setData({ loading: false, generated: false, loadError: "商品过多，请继续筛选后再生成" });
        return;
      }
      await Promise.all(groups.map(async (group) => {
        const candidates = group.representatives
          .filter((item) => item.docId)
          .sort((left, right) => new Date(right.updatedAt || 0).getTime() - new Date(left.updatedAt || 0).getTime());
        for (let index = 0; index < candidates.length; index += 1) {
          const cover = await productsRepository.getProductCoverByDocId(candidates[index].docId).catch(() => "");
          if (cover) {
            group.coverImage = cover;
            break;
          }
        }
        delete group.representatives;
      }));
      const previousFingerprint = this._snapshotFingerprint || "";
      const nextFingerprint = buildSnapshotFingerprint(groups);
      this._allGroups = groups;
      this._snapshotFingerprint = nextFingerprint;
      this.setData({
        loading: false,
        generated: true,
        posterTitle: keyword ? `${keyword}寄售清单` : "在售谷子寄售清单",
        generatedAt: formatGeneratedAt(),
        totalQuantity: groups.reduce((sum, item) => sum + item.quantity, 0),
        totalStyles: groups.length,
        pageIndex: 0,
        activeCategory: "all"
      });
      this.applyCategory();
      if (previousFingerprint && previousFingerprint !== nextFingerprint) {
        wx.showToast({ title: "商品数据已更新，推广图已按最新库存重新生成", icon: "none", duration: 2600 });
      }
    } catch (error) {
      this.setData({ loading: false, loadError: "商品加载失败，请稍后重试", generated: false });
    }
  },

  onKeywordInput(event) {
    this.setData({ keyword: event.detail.value });
  },

  clearKeyword() {
    this.setData({ keyword: "" });
  },

  generate() {
    if (this.data.loading) return;
    this.resetPageScroll();
    this.loadProducts(String(this.data.keyword || "").trim());
  },

  resetPageScroll() {
    this.setData({ scrollTop: 1 }, () => {
      this.setData({ scrollTop: 0 });
    });
  },

  onPosterTitleInput(event) {
    this.setData({ posterTitle: String(event.detail.value || "").slice(0, 20), posterPath: "" });
  },

  onPosterTitleBlur() {
    if (String(this.data.posterTitle || "").trim()) return;
    const keyword = String(this.data.keyword || "").trim();
    this.setData({ posterTitle: keyword ? `${keyword}寄售清单` : "在售谷子寄售清单", posterPath: "" });
  },

  editPosterTitle() {
    wx.showModal({
      title: "编辑图片标题",
      editable: true,
      placeholderText: "请输入1-20字标题",
      content: this.data.posterTitle,
      success: ({ confirm, content }) => {
        if (!confirm) return;
        const title = String(content || "").trim().slice(0, 20);
        if (!title) {
          wx.showToast({ title: "标题不能为空", icon: "none" });
          return;
        }
        this.setData({ posterTitle: title, posterPath: "" });
      }
    });
  },

  applyCategory() {
    const groups = this._allGroups || [];
    const categories = CATEGORY_RULES.map((rule) => ({
      key: rule.key,
      label: rule.label,
      count: rule.key === "all" ? groups.length : groups.filter((item) => item.category === rule.key).length
    }));
    const filtered = this.data.activeCategory === "all" ? groups : groups.filter((item) => item.category === this.data.activeCategory);
    const pageCount = Math.max(1, Math.ceil(filtered.length / PAGE_SIZE));
    const pageIndex = Math.min(this.data.pageIndex, pageCount - 1);
    const visibleProducts = filtered.slice(pageIndex * PAGE_SIZE, (pageIndex + 1) * PAGE_SIZE).map((item) => ({
      ...item,
      title: ellipsis(item.series || `${item.role}${item.typeLabel}`, 10),
      priceText: `¥${formatPrice(item.price)}`,
      quantityText: `在售${item.quantity}`
    }));
    this._filteredGroups = filtered;
    this.setData({ categories, visibleProducts, pageCount, pageIndex, pageText: `第${pageIndex + 1}/${pageCount}页`, posterPath: "" });
    if (visibleProducts.length) {
      setTimeout(() => this.renderPoster().catch(() => {}), 50);
    }
  },

  switchCategory(event) {
    this.setData({ activeCategory: event.currentTarget.dataset.key, pageIndex: 0 }, () => this.applyCategory());
  },

  previousPage() {
    if (this.data.pageIndex <= 0) return;
    this.setData({ pageIndex: this.data.pageIndex - 1 }, () => this.applyCategory());
  },

  nextPage() {
    if (this.data.pageIndex >= this.data.pageCount - 1) return;
    this.setData({ pageIndex: this.data.pageIndex + 1 }, () => this.applyCategory());
  },

  toggleInstructions() {
    this.setData({ instructionsExpanded: !this.data.instructionsExpanded });
  },

  goBack() { wx.navigateBack(); },

  async resolveImagePath(source) {
    const src = String(source || "").trim();
    if (!src) return "";
    if (/^cloud:\/\//i.test(src)) {
      const result = await wx.cloud.getTempFileURL({ fileList: [src] });
      const file = result.fileList && result.fileList[0];
      if (!file || !file.tempFileURL) return "";
      return this.resolveImagePath(file.tempFileURL);
    }
    return new Promise((resolve) => {
      wx.getImageInfo({ src, success: (res) => resolve(res.path || src), fail: () => resolve("") });
    });
  },

  roundRect(ctx, x, y, width, height, radius, fillStyle) {
    ctx.beginPath();
    ctx.moveTo(x + radius, y);
    ctx.arcTo(x + width, y, x + width, y + height, radius);
    ctx.arcTo(x + width, y + height, x, y + height, radius);
    ctx.arcTo(x, y + height, x, y, radius);
    ctx.arcTo(x, y, x + width, y, radius);
    ctx.closePath();
    ctx.setFillStyle(fillStyle);
    ctx.fill();
  },

  async renderPoster(options = {}) {
    const products = options.products || this.data.visibleProducts || [];
    if (!products.length) throw new Error("没有可生成的商品");
    const pageIndex = Number.isInteger(options.pageIndex) ? options.pageIndex : this.data.pageIndex;
    const pageCount = Number.isInteger(options.pageCount) ? options.pageCount : this.data.pageCount;
    const totalStyles = Number.isInteger(options.totalStyles) ? options.totalStyles : this.data.totalStyles;
    const totalQuantity = Number.isFinite(options.totalQuantity) ? options.totalQuantity : this.data.totalQuantity;
    const width = 750;
    const cardWidth = 321;
    const cardHeight = 158;
    const gapX = 16;
    const gapY = 16;
    const startX = 46;
    const startY = 48;
    const rowCount = Math.ceil(products.length / 2);
    const height = startY + rowCount * cardHeight + Math.max(0, rowCount - 1) * gapY + 48;
    const [backgroundPath, ...imagePaths] = await Promise.all([
      this.resolveImagePath("/promotion/assets/dreamy-cloud-bg.png"),
      ...products.map((item) => this.resolveImagePath(item.coverImage))
    ]);
    if (this.data.canvasHeight !== height) {
      await new Promise((resolve) => this.setData({ canvasHeight: height }, resolve));
    }
    const ctx = wx.createCanvasContext("goodsPosterCanvas", this);
    ctx.setFillStyle("#dceaff");
    ctx.fillRect(0, 0, width, height);
    if (backgroundPath) ctx.drawImage(backgroundPath, 0, 0, width, height);
    this.roundRect(ctx, 30, 28, 690, height - 56, 30, "rgba(255,255,255,.78)");
    products.forEach((item, index) => {
      const col = index % 2;
      const row = Math.floor(index / 2);
      const x = startX + col * (cardWidth + gapX);
      const y = startY + row * (cardHeight + gapY);
      this.roundRect(ctx, x, y, cardWidth, cardHeight, 18, "rgba(255,255,255,.94)");
      if (imagePaths[index]) {
        ctx.save();
        this.roundRect(ctx, x + 12, y + 12, 126, 134, 12, "#eef2fb");
        ctx.beginPath();
        ctx.rect(x + 12, y + 12, 126, 134);
        ctx.clip();
        ctx.drawImage(imagePaths[index], x + 12, y + 12, 126, 134);
        ctx.restore();
      } else {
        ctx.setFillStyle("#e7e8ff");
        ctx.fillRect(x + 12, y + 12, 126, 134);
        ctx.setFillStyle("#8b83e9");
        ctx.setFontSize(24);
        ctx.setTextAlign("center");
        ctx.fillText("谷子", x + 75, y + 88);
      }
      ctx.setTextAlign("left");
      ctx.setFillStyle("#101d3a");
      ctx.setFontSize(23);
      const productTitle = item.series || item.title || `${item.role || ""}${item.typeLabel || ""}`;
      ctx.fillText(fitCanvasText(ctx, productTitle, cardWidth - 174), x + 154, y + 54);
      ctx.setFillStyle("#ff3b88");
      ctx.setFontSize(31);
      ctx.fillText(item.priceText, x + 154, y + 111);
      ctx.setTextAlign("right");
      ctx.setFillStyle("#6d7895");
      ctx.setFontSize(19);
      ctx.fillText(item.quantityText, x + cardWidth - 14, y + 111);
    });
    await new Promise((resolve) => ctx.draw(false, resolve));
    const posterPath = await new Promise((resolve, reject) => {
      wx.canvasToTempFilePath({
        canvasId: "goodsPosterCanvas",
        width,
        height,
        destWidth: width * 2,
        destHeight: height * 2,
        fileType: "png",
        quality: 1,
        success: (res) => resolve(res.tempFilePath),
        fail: reject
      }, this);
    });
    if (options.cache !== false) this.setData({ posterPath });
    return posterPath;
  },

  async saveCurrentPoster() {
    const groups = this._filteredGroups || [];
    if (this.data.saving || !groups.length) return;
    this.setData({ saving: true });
    const pageCount = Math.ceil(groups.length / PAGE_SIZE);
    const totalQuantity = groups.reduce((sum, item) => sum + item.quantity, 0);
    wx.showLoading({ title: `正在保存 1/${pageCount}`, mask: true });
    try {
      for (let pageIndex = 0; pageIndex < pageCount; pageIndex += 1) {
        wx.showLoading({ title: `正在保存 ${pageIndex + 1}/${pageCount}`, mask: true });
        const pageGroups = groups.slice(pageIndex * PAGE_SIZE, (pageIndex + 1) * PAGE_SIZE);
        const products = pageGroups.map((item) => ({
          ...item,
          title: ellipsis(item.series || `${item.role}${item.typeLabel}`, 10),
          priceText: `¥${formatPrice(item.price)}`,
          quantityText: `在售${item.quantity}`
        }));
        const isCurrentPage = pageIndex === this.data.pageIndex;
        const filePath = await this.renderPoster({ products, pageIndex, pageCount, totalQuantity, totalStyles: groups.length, cache: isCurrentPage });
        await new Promise((resolve, reject) => wx.saveImageToPhotosAlbum({ filePath, success: resolve, fail: reject }));
      }
      wx.showToast({ title: pageCount > 1 ? `已保存${pageCount}张图片` : "图片已保存到相册", icon: "success" });
    } catch (error) {
      const message = String(error && (error.errMsg || error.message) || "");
      if (/auth|deny|permission/i.test(message)) {
        wx.showModal({ title: "需要相册权限", content: "请在设置中允许保存图片到相册。", confirmText: "去设置", success: (res) => res.confirm && wx.openSetting() });
      } else {
        wx.showToast({ title: "保存失败，请稍后重试", icon: "none" });
      }
    } finally {
      wx.hideLoading();
      this.setData({ saving: false });
    }
  },

  async shareCurrentPoster() {
    if (this.data.saving || !this.data.visibleProducts.length) return;
    this.setData({ saving: true });
    wx.showLoading({ title: "正在生成分享图", mask: true });
    try {
      const filePath = this.data.posterPath || await this.renderPoster();
      wx.hideLoading();
      if (wx.showShareImageMenu) {
        await new Promise((resolve, reject) => wx.showShareImageMenu({ path: filePath, success: resolve, fail: reject }));
      } else {
        wx.previewImage({ urls: [filePath], current: filePath });
        wx.showToast({ title: "请长按图片保存或转发", icon: "none" });
      }
    } catch (error) {
      wx.hideLoading();
      const message = String(error && (error.errMsg || error.message) || "");
      if (!/cancel/i.test(message)) wx.showToast({ title: "分享图片生成失败", icon: "none" });
    } finally {
      this.setData({ saving: false });
    }
  },

  onShareAppMessage() {
    return buildShareAppMessage({
      title: this.data.posterTitle,
      path: "/promotion/pages/goods/goods",
      imageUrl: this.data.posterPath || "/assets/share-cover.jpg"
    });
  }
});
