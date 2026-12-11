const { ensurePendingSoldBatches, normalizeRateFraction } = require("./consignmentRate");

function fmt2(value) {
  return Number(value || 0).toFixed(2);
}

function calcPayableAmount(price, quantity, rateFraction) {
  const grossAmount = Number(price || 0) * Number(quantity || 0);
  const commissionAmount = grossAmount * normalizeRateFraction(rateFraction);
  return grossAmount - commissionAmount;
}

function formatDateTimeLabel(value) {
  const date = new Date(value || Date.now());
  if (Number.isNaN(date.getTime())) {
    return "";
  }
  const pad = (number) => String(number).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

function getQualityLabel(quality) {
  return quality === "flaw" ? "有瑕" : "无暇";
}

function getProductCoverImage(product) {
  if (!product || typeof product !== "object") return "";
  const images = product.images;
  return String(
    (Array.isArray(images) ? images[0] : images)
    || product.coverImage
    || product.image
    || product.imageUrl
    || ""
  );
}

function buildPendingSettlementItems(product, fallbackRateFraction) {
  const pendingBatches = ensurePendingSoldBatches(product, fallbackRateFraction);
  return pendingBatches
    .map((batch, batchIndex) => {
      const unsettledQty = Math.max(0, Number(batch.qty || 0) - Number(batch.settledQty || 0));
      if (!unsettledQty) {
        return null;
      }

      const rateFraction = normalizeRateFraction(batch.rateFraction);
      const price = Number(batch.price != null ? batch.price : product.price || 0);
      const totalPrice = price * unsettledQty;
      const payableAmount = calcPayableAmount(price, unsettledQty, rateFraction);
      const batchSaleAmount = Number(batch.saleAmount || 0);
      const unitSaleAmount = batch.qty > 0 && batchSaleAmount > 0 ? batchSaleAmount / Number(batch.qty || 1) : price;
      const saleAmount = Number((unitSaleAmount * unsettledQty).toFixed(2));
      const docId = product._id || product.id || "";

      return {
        id: docId,
        rowKey: `${docId}-${batchIndex}`,
        productId: product.id,
        productStatus: product.status || "up",
        role: product.role || "-",
        productSeries: product.series || "-",
        ip: product.ip || "-",
        title: `${product.role || ""} · ${product.series || ""}`.trim(),
        soldQty: unsettledQty,
        price,
        totalPrice,
        totalPriceText: fmt2(totalPrice),
        saleAmount,
        saleAmountText: fmt2(saleAmount),
        payableAmount,
        payableText: fmt2(payableAmount),
        rate: Number((rateFraction * 100).toFixed(2)),
        rateFraction,
        batchIndex,
        settledQty: Math.max(0, Number(batch.settledQty || 0)),
        type: product.customType || product.type || "-",
        series: product.ip || product.series || "-",
        quality: product.purchaseRecord || "无",
        qualityLabel: getQualityLabel(product.quality),
        qualityClassName: product.quality === "flaw" ? "quality-badge--flaw" : "quality-badge--clean",
        soldTimeText: formatDateTimeLabel(batch.soldAt || product.updatedAt || product.createdAt),
        selected: true,
        coverImage: getProductCoverImage(product)
      };
    })
    .filter(Boolean);
}

function buildDatabasePendingSettlementItems(product, settlementRecords, fallbackRateFraction) {
  // Older product records may only have soldCount, or may use legacy batch
  // quantity field names. Normalize and synthesize batches before reconciling
  // them with settlement records so sold-but-unsettled goods are not skipped.
  const batches = ensurePendingSoldBatches(product, fallbackRateFraction);
  if (!batches.length) return [];

  const productKeys = new Set([product && product._id, product && product.id]
    .map((value) => String(value || "").trim())
    .filter(Boolean));
  let recordSettledTotal = 0;

  (settlementRecords || []).forEach((record) => {
    const items = Array.isArray(record && record.settlementItems) ? record.settlementItems : [];
    items.forEach((item) => {
      const itemKeys = [item && item.id, item && item.productId]
        .map((value) => String(value || "").trim())
        .filter(Boolean);
      if (!itemKeys.some((key) => productKeys.has(key))) return;
      recordSettledTotal += Math.max(0, Number(item && (item.soldQty != null ? item.soldQty : item.quantity) || 0));
    });
  });

  const existingSettledTotal = batches.reduce((sum, batch) => {
    const qty = Math.max(0, Number(batch && batch.qty || 0));
    return sum + Math.min(qty, Math.max(0, Number(batch && batch.settledQty || 0)));
  }, 0);
  let additionalSettled = Math.max(0, recordSettledTotal - existingSettledTotal);
  let pendingCount = 0;
  let settledCount = 0;
  const reconciledBatches = batches.map((batch) => {
    const qty = Math.max(0, Number(batch && batch.qty || 0));
    const batchSettled = Math.max(0, Number(batch && batch.settledQty || 0));
    const baseSettled = Math.min(qty, batchSettled);
    const settledNow = Math.min(Math.max(0, qty - baseSettled), additionalSettled);
    additionalSettled -= settledNow;
    const settledQty = baseSettled + settledNow;
    pendingCount += Math.max(0, qty - settledQty);
    settledCount += settledQty;
    return { ...batch, qty, settledQty };
  });

  return buildPendingSettlementItems({
    ...product,
    soldCount: pendingCount,
    settledCount,
    soldBatches: reconciledBatches
  }, fallbackRateFraction);
}

function reconcileDatabaseInventory(product, settlementRecords) {
  const totalQuantity = Math.max(0, Number(product && product.totalQuantity || 0));
  const storedBatches = Array.isArray(product && product.soldBatches) ? product.soldBatches : [];
  const batches = storedBatches.length ? storedBatches : ensurePendingSoldBatches(product, 0);
  const productKeys = new Set([product && product._id, product && product.id]
    .map((value) => String(value || "").trim())
    .filter(Boolean));
  let recordSettledTotal = 0;

  (settlementRecords || []).forEach((record) => {
    const items = Array.isArray(record && record.settlementItems) ? record.settlementItems : [];
    items.forEach((item) => {
      const itemKeys = [item && item.id, item && item.productId]
        .map((value) => String(value || "").trim())
        .filter(Boolean);
      if (!itemKeys.some((key) => productKeys.has(key))) return;
      recordSettledTotal += Math.max(0, Number(item && (item.soldQty != null ? item.soldQty : item.quantity) || 0));
    });
  });

  const rawSettledCount = Math.max(0, Number(product && product.settledCount || 0));
  const settledCount = Math.min(totalQuantity, Math.max(rawSettledCount, recordSettledTotal));
  let additionalSettled = Math.max(0, recordSettledTotal - batches.reduce((sum, batch) => {
    const qty = Math.max(0, Number(batch && batch.qty || 0));
    return sum + Math.min(qty, Math.max(0, Number(batch && batch.settledQty || 0)));
  }, 0));
  let batchPendingCount = 0;
  const soldBatches = batches.map((batch) => {
    const qty = Math.max(0, Number(batch && batch.qty || 0));
    const baseSettled = Math.min(qty, Math.max(0, Number(batch && batch.settledQty || 0)));
    const allocated = Math.min(Math.max(0, qty - baseSettled), additionalSettled);
    additionalSettled -= allocated;
    const settledQty = baseSettled + allocated;
    batchPendingCount += Math.max(0, qty - settledQty);
    return { ...batch, qty, settledQty };
  });
  const rawSoldCount = Math.max(0, Number(product && product.soldCount || 0));
  const soldCount = Math.min(
    Math.max(0, totalQuantity - settledCount),
    batches.length ? batchPendingCount : rawSoldCount
  );
  const remainingCount = Math.max(0, totalQuantity - soldCount - settledCount);

  return { totalQuantity, soldCount, settledCount, remainingCount, soldBatches };
}

function getRecordedSettledQuantity(product, settlementRecords) {
  const productKeys = new Set([product && product._id, product && product.id]
    .map((value) => String(value || "").trim())
    .filter(Boolean));
  return (settlementRecords || []).reduce((recordTotal, record) => {
    const items = Array.isArray(record && record.settlementItems) ? record.settlementItems : [];
    return recordTotal + items.reduce((itemTotal, item) => {
      const itemKeys = [item && item.id, item && item.productId]
        .map((value) => String(value || "").trim())
        .filter(Boolean);
      if (!itemKeys.some((key) => productKeys.has(key))) return itemTotal;
      return itemTotal + Math.max(0, Number(item && (item.soldQty != null ? item.soldQty : item.quantity) || 0));
    }, 0);
  }, 0);
}

module.exports = {
  buildDatabasePendingSettlementItems,
  buildPendingSettlementItems,
  calcPayableAmount,
  fmt2,
  getProductCoverImage,
  getRecordedSettledQuantity,
  reconcileDatabaseInventory
};
