import { isDeepStrictEqual as same } from 'node:util';
import { axes, group } from './axis-boundary';

export const batch = 'DEMO-L45-89F8C30FB24641FB9EC9';
export const sample = {
  brandName: (batch + '-品牌长名称-' + '长名称核对'.repeat(31)).slice(0, 160),
  itemName: batch + '-专用款',
  code: (batch + '-K-' + 'QWERTY2026'.repeat(4)).slice(0, 64),
  barcode: batch + '-S',
};
export const money = { tagPrice:'98765432101234.5678', outPrice:'87654321012345.6789', costPrice:'76543210123456.7891' };
export const source = { color: axes.color, size: axes.size, group };
export const root = '/admin/product/';
export const endpoints = {
  brand: ['POST', root + 'brand'], item: ['POST', root + 'item'], code: ['PUT', root + 'item'],
  sku: ['POST', root + 'item/sku'], stopitem: ['PUT', root + 'item/status'], stopbrand: ['PUT', root + 'brand/disabled'],
} as const;
export type Step = keyof typeof endpoints;
export type Kind = 'brand' | 'item';
export const steps = Object.keys(endpoints) as Step[];
export function empty() {
  return { brandId: '', itemId: '', itemBrandId: '', itemColorId: '', itemSizeId: '', skuId: '',
    brandVersion: -1, itemVersion: -1, skuVersion: -1, brandDisabled: false, itemDisabled: false, skuDisabled: false,
    moneyExact: false, skuCreated: false };
}
export type State = ReturnType<typeof empty>;
export function ok(check: unknown, issue: string): asserts check {
  if (!check) throw Object.assign(Error('本批核验不符'), { issue });
}
export function id(v: unknown): v is string {
  return typeof v === 'string' && /^[1-9]\d{15,18}$/.test(v) && BigInt(v) <= 9223372036854775807n;
}
export function grants(user: any) {
  ok(user?.administratorFlag === true && user.disabledFlag === false, 'admin-status');
  ok(user.permissionVersion && Array.isArray(user.fieldPermissions), 'admin-permissions');
  // 历史管理员可使用短主键，新建业务记录仍须为 16–19 位十进制字符串。
  ok(typeof user.id === 'string' && /^[1-9]\d{0,18}$/.test(user.id) && BigInt(user.id) <= 9223372036854775807n, 'admin-id');
  const view = {
    productBrand: ['code', 'name', 'disabledFlag'],
    productItem: ['name','code','colors','sizes','brands','splitBrandFlag','disabledFlag','approvedFlag','sizeGroupId','skus','setFlag','designFlag',...Object.keys(money)],
    productSku: [...Object.keys(money),'disabledFlag','priceApprovedFlag'], productItemColor:['disabledFlag'],
    productItemSize:['disabledFlag','outPrice'],
    productBarcode:['itemId','itemColorId','itemSizeId','itemBrandId','barcode','subItemCode','barcodeApprovedFlag'],
    productPrice:['itemId','itemName','itemColorId','itemSizeId','itemBrandId','barcode','barcodeApprovedFlag','priceApprovedFlag','disabledFlag',...Object.keys(money)],
  };
  const edit = {productBrand:['name','disabledFlag'],
    productItem:['code','name','colors','sizes','brands','sizeGroupId','splitBrandFlag','disabledFlag','skus',...Object.keys(money)],
    productPriceCreate:Object.keys(money), productBarcodeCreate:['itemId','itemColorId','itemSizeId','itemBrandId','barcode']};
  for (const groups of [view, edit]) for (const [resource, fields] of Object.entries(groups)) for (const key of fields) {
    const hit = user.fieldPermissions.filter((g: any) => g.resourceCode === resource && g.fieldCode === key);
    ok(hit.length === 1 && hit[0].canView && (groups !== edit || hit[0].canEdit), 'grant-' + resource + '-' + key);
  }
}
function variant(row: any, key: 'size'|'color') {
  const source = axes[key];
  const expected: Record<string, unknown> = { code: source.code, name: source.name, sortOrder: 1, [key+'Id']: source.id };
  const nullable = key === 'color' ? ['embroideryColorName','embroideryColorCode']
    : ['sizeSpec','cupModel','customerCode','customerProductName','pieceLength','pieceWidth','pieceHeight','pieceVolume','netWeight','outPrice'];
  for (const k of nullable) if (Object.hasOwn(row, k)) expected[k] = null;
  ok(same(expected, row), 'variant-' + key);
}
export function intent(step: Step, body: any, s: State) {
  if (step === 'brand') return ok(!s.brandId && same(body, {name: sample.brandName}), 'auto-brand');
  ok(id(s.brandId) && !s.brandDisabled && s.brandVersion === 0, 'brand-owner');
  if (step === 'item') {
    ok(!s.itemId && body.colors?.length === 1 && body.sizes?.length === 1, 'new-axes');
    variant(body.colors[0], 'color');
    variant(body.sizes[0], 'size');
    return ok(same(body, { name:sample.itemName, initialDesignFlag:false, ...money, splitBrandFlag:true,
      brands:[{brandId:s.brandId,primaryFlag:true}], sizeGroupId:group.id, colors:body.colors, sizes:body.sizes }), 'auto-item');
  }
  ok(id(s.itemId) && s.moneyExact && [s.itemBrandId, s.itemColorId, s.itemSizeId].every(id), 'item-owner');
  if (step === 'code') return ok(s.itemVersion === 0 && !s.skuCreated &&
    same(body, { id:s.itemId, version:0, code:sample.code }), 'rename-only');
  if (step === 'sku') {
    const combination = { itemColorId:s.itemColorId, itemSizeId:s.itemSizeId, itemBrandId:s.itemBrandId };
    return ok(s.itemVersion === 1 && !s.skuCreated && same(body, {id:s.itemId, version:1, itemBrandIds:[s.itemBrandId],
      skuCombinations:[combination], barcodes:[{...combination, barcode:sample.barcode}]}), 'sku-only');
  }
  ok(s.skuCreated && s.skuDisabled && id(s.skuId) && s.skuVersion === 0, 'sku-status');
  if (step === 'stopitem') return ok(!s.itemDisabled && s.itemVersion === 2 &&
    same(body, { id:s.itemId, version:2, disabledFlag:true }), 'stop-item');
  ok(s.itemDisabled && s.itemVersion === 3 && same(body, { id:s.brandId, version:0, disabledFlag:true }), 'stop-brand');
}

// 只从经确认的成功响应认领新主键。所有二次读取均要求与首次认领一致。
export function acknowledge(step: Step, value: unknown, s: State) {
  if (step === 'brand' || step === 'item') {
    ok(id(value) && !Object.values(s).includes(value) && !Object.values(source).some(x => x.id === value), 'new-id');
    if (step === 'brand') { s.brandId = value; s.brandVersion = 0; }
    else { s.itemId = value; s.itemVersion = 0; }
    return;
  }
  if (step === 'sku') {
    ok(value === 1, 'sku-count');
    s.skuCreated = true;
    s.skuVersion = 0;
    s.skuDisabled = true;
  } else ok(value == null, 'update-result');
  if (step === 'stopbrand') {
    s.brandVersion++;
    s.brandDisabled = true;
  } else {
    s.itemVersion++;
    if (step === 'stopitem') s.itemDisabled = true;
  }
}

export function doc(row: any, kind: Kind, s: State) {
  const isItem = kind === 'item';
  ok(row?.id === (isItem ? s.itemId : s.brandId) && id(row.id)
    && row.version === (isItem ? s.itemVersion : s.brandVersion)
    && row.disabledFlag === (isItem ? s.itemDisabled : s.brandDisabled)
    && row.name === (isItem ? sample.itemName : sample.brandName), 'owned-' + kind);
  const auto = !isItem || s.itemVersion === 0;
  ok(row.autoCode === auto && (auto ? (isItem ? /^KH\d{16}$/ : /^PP\d{16}$/).test(row.code)
    : row.code === sample.code), 'numbering-' + kind);
  if (isItem) ok(!row.ownerSetId && row.setFlag === false && row.splitBrandFlag === true && row.approvedFlag === false
    && row.designFlag === false && row.quoteSubmittedFlag !== true && row.quoteCustomerId == null, 'formal-only');
}
function decimal(row: any) {
  for (const [key, value] of Object.entries(money)) ok(row[key] === value, 'decimal-' + key);
}
function sku(row: any, s: State) {
  ok(id(row?.id) && row.itemId === s.itemId && row.itemColorId === s.itemColorId && row.itemSizeId === s.itemSizeId &&
    row.itemBrandId === s.itemBrandId && row.barcode === sample.barcode && row.disabledFlag === true && row.version === 0 &&
    row.barcodeApprovedFlag === false && row.priceApprovedFlag === false && !row.subItemCode &&
    row.effectiveFrom == null && row.effectiveTo == null, 'sku-state');
  decimal(row);
}
export function detail(row: any, kind: Kind, s: State) {
  doc(row, kind, s);
  if (kind === 'brand') return;
  ok(row.sizeGroupId === group.id && row.colors?.length === 1 && row.sizes?.length === 1 && row.brands?.length === 1
    && Array.isArray(row.skus) && row.skus.length === Number(s.skuCreated), 'item-structure');
  for (const key of ['images','attachments','attachmentFiles','parts','customers','materials','mappings','factories','operations','crafts','measurements'])
    ok(row[key] == null || Array.isArray(row[key]) && !row[key].length, 'unrelated-row');
  decimal(row);
  const color = row.colors[0], size = row.sizes[0], brand = row.brands[0];
  for (const key of ['color','size'] as const) {
    const axis = row[key + 's'][0];
    ok(id(axis.id) && axis.id !== axes[key].id && axis[key+'Id'] === axes[key].id && axis.code === axes[key].code
      && axis.name === axes[key].name && axis.itemId === s.itemId && axis.version === 0 && axis.disabledFlag === false, 'axis-' + key);
  }
  ok(!color.imageFile && !color.garmentFile && !color.imageFileId && !color.garmentFileId && size.outPrice == null, 'image-price');
  ok(id(brand.id) && brand.id !== s.brandId && brand.brandId === s.brandId && brand.brandName === sample.brandName &&
    brand.primaryFlag === true && brand.itemId === s.itemId && brand.version === 0, 'brand-link');
  const links = { itemColorId:color.id, itemSizeId:size.id, itemBrandId:brand.id };
  if (!s.itemBrandId) {
    ok(s.itemVersion === 0 && new Set(Object.values(links)).size === 3, 'claim-links');
    Object.assign(s, links);
  } else ok(s.itemColorId === color.id && s.itemSizeId === size.id && s.itemBrandId === brand.id, 'links-changed');
  s.moneyExact = true;
  if (s.skuCreated) {
    sku(row.skus[0], s);
    if (!s.skuId) { ok(s.itemVersion === 2, 'claim-sku'); s.skuId = row.skus[0].id; }
    ok(row.skus[0].id === s.skuId, 'sku-changed');
  }
}
export function price(row: any, s: State) {
  ok(s.skuCreated && id(s.skuId) && row?.id === s.skuId && row.itemCode === sample.code && row.itemName === sample.itemName &&
    row.itemVersion === s.itemVersion && row.brandName === sample.brandName && row.colorName === axes.color.name &&
    row.sizeName === axes.size.name && row.colorId === axes.color.id && row.sizeId === axes.size.id &&
    (row.brandId == null || row.brandId === s.brandId), 'price-row');
  sku(row, s);
}
