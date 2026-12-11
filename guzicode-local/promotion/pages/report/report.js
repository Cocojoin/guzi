const productsRepository = require("../../../utils/productsRepository");
const usersRepository = require("../../../utils/usersRepository");
const dataAccessService = require("../../../utils/dataAccessService");
const { getDisplayStatus } = require("../../../utils/productPresentation");
const session = require("../../../utils/session");

const num = (value) => Number.isFinite(Number(value)) ? Number(value) : 0;
const monthOf = (value) => String(value || "").replace(/\//g, "-").slice(0, 7);
const inMonth = (value, month) => monthOf(value) === month;
const today = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
};

Page({
  data: {
    statusBarHeight: 20, navBarHeight: 44, contentPaddingTop: 64,
    loading: true, saving: false, selectedMonth: "", maxMonth: "", generatedDate: "",
    grossDisplay: "¥0.00", ipCount: 0, totalProducts: 0, upCount: 0, soldCount: 0,
    consignerCount: 0, consignerNew: 0, userCount: 0, userNew: 0,
    canvasWidth: 375, canvasHeight: 610
  },

  onLoad() {
    const current = session.getSession();
    if (!current || current.role !== "admin") return wx.reLaunch({ url: "/auth/pages/entry/entry" });
    const info = wx.getSystemInfoSync();
    const menu = wx.getMenuButtonBoundingClientRect();
    const statusBarHeight = info.statusBarHeight || 20;
    const navBarHeight = menu ? menu.height + (menu.top - statusBarHeight) * 2 : 44;
    const d = new Date();
    const selectedMonth = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
    this.setData({ statusBarHeight, navBarHeight, contentPaddingTop: statusBarHeight + navBarHeight, selectedMonth, maxMonth: selectedMonth, generatedDate: today() });
    this.loadReport();
  },

  async loadReport() {
    this.setData({ loading: true });
    try {
      const safe = (p) => p.catch(() => []);
      const [products, records, users, consigners] = await Promise.all([
        safe(productsRepository.getAllProducts()), safe(dataAccessService.fetchAll("settlement_records")),
        safe(usersRepository.listUsers()), safe(usersRepository.listConsignmentUsers())
      ]);
      this._source = { products, records, users, consigners };
      this.applyMonth();
    } catch (error) {
      console.error("load promotion report failed", error);
      wx.showToast({ title: "月报数据加载失败", icon: "none" });
    } finally { this.setData({ loading: false }); }
  },

  applyMonth() {
    const month = this.data.selectedMonth;
    const { products = [], records = [], users = [], consigners = [] } = this._source || {};
    let gross = 0, soldCount = 0;
    const ips = new Set();
    records.filter((r) => inMonth(r.date || r.settledAt, month)).forEach((r) => {
      const items = Array.isArray(r.settlementItems) ? r.settlementItems : [];
      if (!items.length) gross += num(r.gross || r.settledPriceTotal);
      items.forEach((item) => {
        const qty = Math.max(0, num(item.soldQty));
        soldCount += qty;
        gross += num(item.totalPrice != null ? item.totalPrice : num(item.price) * qty);
        const ip = String(item.ip || item.ipName || item.series || "").trim();
        if (ip) ips.add(ip);
      });
    });
    this.setData({
      grossDisplay: `¥${gross.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`,
      ipCount: ips.size, soldCount, totalProducts: products.length,
      upCount: products.filter((p) => getDisplayStatus(p) === "up").length,
      consignerCount: consigners.length,
      consignerNew: consigners.filter((u) => inMonth(u.consignmentEnabledAt || u.createdAt || u.updatedAt, month)).length,
      userCount: users.length,
      userNew: users.filter((u) => inMonth(u.createdAt || u.registeredAt || u.updatedAt, month)).length
    });
  },

  changeMonth(e) { this.setData({ selectedMonth: e.detail.value }, () => this.applyMonth()); },
  goBack() { wx.navigateBack(); },

  createPoster() {
    return new Promise((resolve, reject) => {
      const d = this.data, ctx = wx.createCanvasContext("reportCanvas", this);
      const round = (x, y, w, h, r, color) => { ctx.beginPath(); ctx.setFillStyle(color); ctx.arc(x+r,y+r,r,Math.PI,1.5*Math.PI);ctx.lineTo(x+w-r,y);ctx.arc(x+w-r,y+r,r,1.5*Math.PI,0);ctx.lineTo(x+w,y+h-r);ctx.arc(x+w-r,y+h-r,r,0,.5*Math.PI);ctx.lineTo(x+r,y+h);ctx.arc(x+r,y+h-r,r,.5*Math.PI,Math.PI);ctx.closePath();ctx.fill(); };
      ctx.setFillStyle("#edf6ff"); ctx.fillRect(0,0,375,610); round(14,14,347,570,16,"#ffffff");
      ctx.setFillStyle("#142650");ctx.setFontSize(22);ctx.fillText("谷圈星社",32,55);ctx.setFontSize(13);ctx.setFillStyle("#7785a4");ctx.fillText(d.selectedMonth,285,52);
      round(28,78,319,118,14,"#fff3fb");ctx.setFillStyle("#142650");ctx.setFontSize(17);ctx.fillText("本月帮谷友成交",45,112);ctx.setFillStyle("#d856ba");ctx.setFontSize(42);ctx.fillText(d.grossDisplay,45,168);
      const labels=["寄售 IP","平台总商品","当前在售","本月成交"], vals=[d.ipCount,d.totalProducts,d.upCount,d.soldCount];
      vals.forEach((v,i)=>{const x=28+i*80;round(x,210,73,84,10,"#f8faff");ctx.setFillStyle("#142650");ctx.setFontSize(24);ctx.fillText(String(v),x+14,245);ctx.setFontSize(11);ctx.setFillStyle("#7582a0");ctx.fillText(labels[i],x+11,272);});
      round(28,312,151,112,14,"#ffeaf4");round(196,312,151,112,14,"#e9f5ff");ctx.setFillStyle("#142650");ctx.setFontSize(28);ctx.fillText(`${d.consignerCount} 人`,45,352);ctx.fillText(`${d.userCount} 人`,213,352);ctx.setFontSize(15);ctx.fillText("寄售谷友",45,380);ctx.fillText("小程序用户",213,380);ctx.setFontSize(12);ctx.fillText(`本月新增 ${d.consignerNew}`,45,404);ctx.fillText(`本月新增 ${d.userNew}`,213,404);
      round(28,442,319,83,14,"#f8faff");ctx.setFillStyle("#142650");ctx.setFontSize(19);ctx.fillText("把你的谷子交给我们寄售",44,476);ctx.setFontSize(13);ctx.setFillStyle("#72809d");ctx.fillText("省心代售 · 透明结算",44,502);ctx.setFontSize(11);ctx.fillText(`数据由「谷圈星社」于 ${d.generatedDate} 生成`,68,560);
      ctx.draw(false, () => setTimeout(() => wx.canvasToTempFilePath({ canvasId:"reportCanvas", width:375, height:610, destWidth:750, destHeight:1220, success:r=>resolve(r.tempFilePath), fail:reject }, this), 120));
    });
  },

  async saveImage() {
    if (this.data.saving) return;
    this.setData({ saving: true });
    try { const path = await this.createPoster(); await new Promise((resolve,reject)=>wx.saveImageToPhotosAlbum({filePath:path,success:resolve,fail:reject})); wx.showToast({title:"已保存到相册"}); }
    catch (e) { wx.showToast({ title: "保存失败，请检查相册权限", icon: "none" }); }
    finally { this.setData({ saving:false }); }
  },

  async shareImage() {
    if (this.data.saving) return;
    this.setData({ saving:true });
    try { const path=await this.createPoster(); if (wx.showShareImageMenu) wx.showShareImageMenu({path}); else wx.previewImage({urls:[path]}); }
    catch(e){ wx.showToast({title:"图片生成失败",icon:"none"}); }
    finally { this.setData({ saving:false }); }
  }
});
