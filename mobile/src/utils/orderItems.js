// 將後端的單筆原始訂單品項（customizations 是 {optionType, label, ...} 資料列的平面陣列）轉為行動介面預期的扁平格式 {size, sweetness, ice, toppings}。
// 下方的 normalizeOrderItem 則用於正規化行動 App 自己的購物車品項。該品項本來就是扁平格式，不會讀取 customizations 陣列。
export function toLocalOrderItem(item) {
  return {
    id: item.id,
    drinkId: item.menuItemId,
    itemName: item.itemName,
    name: item.itemName,
    quantity: item.quantity,
    unitPrice: item.unitPrice,
    subtotal: item.subtotal,
    size: item.customizations?.find((customization) => customization.optionType === "size")?.label ?? "L",
    sweetness: item.customizations?.find((customization) => customization.optionType === "sweetness")?.label ?? "",
    ice: item.customizations?.find((customization) => customization.optionType === "ice")?.label ?? "",
    toppings: (item.customizations || [])
      .filter((customization) => customization.optionType === "topping")
      .map((customization) => customization.label),
    customizationOptionIds: (item.customizations || [])
      .map((customization) => customization.customizationOptionId)
      .filter(Boolean)
  };
}

export function normalizeOrderItem(item) {
  const itemName = item.itemName ?? item.name ?? "";
  return {
    ...item,
    drinkId: item.drinkId ?? item.menuItemId ?? item.id,
    name: item.name ?? itemName,
    itemName,
    size: item.size ?? "L",
    unitPrice: item.unitPrice ?? (item.quantity > 0 ? Math.round(item.subtotal / item.quantity) : item.subtotal),
    toppings: item.toppings ?? []
  };
}

export function summarizeOrderItems(items) {
  return {
    quantity: items.reduce((sum, item) => sum + item.quantity, 0),
    subtotal: items.reduce((sum, item) => sum + item.subtotal, 0),
    firstItemName: items[0]?.itemName ?? items[0]?.name ?? ""
  };
}

export function formatOrderItemCustomizations(item, options = {}) {
  const { separator = " · ", noToppingsLabel = "" } = options;
  const toppings = item.toppings?.length ? item.toppings.join("、") : noToppingsLabel;
  return [item.size, item.sweetness, item.ice, toppings].filter(Boolean).join(separator);
}
