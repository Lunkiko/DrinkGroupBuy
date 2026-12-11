// 按照相近的飲料顏色排序，供四欄頭像選擇器使用。
export const AVATAR_OPTIONS = [
  { key: "bubble_tea", label: "珍珠奶茶" },
  { key: "pudding_milk_tea", label: "布丁奶茶" },
  { key: "milk_foam_black_tea", label: "奶蓋紅茶" },
  { key: "lemon_black_tea", label: "檸檬紅茶" },
  { key: "mango_smoothie", label: "芒果冰沙" },
  { key: "honey_lemon", label: "蜂蜜檸檬" },
  { key: "white_peach_oolong", label: "白桃烏龍" },
  { key: "pomelo_qing_tea", label: "柚香青茶" },
  { key: "jasmine_green_tea", label: "茉莉綠茶" },
  { key: "high_mountain_tea", label: "高山青茶" },
  { key: "matcha_latte", label: "抹茶拿鐵" },
  { key: "strawberry_milk", label: "草莓鮮奶" },
  { key: "hibiscus_tea", label: "洛神花茶" },
  { key: "taro_milk", label: "芋頭鮮奶" },
  { key: "grape_fruit_tea", label: "葡萄果茶" },
  { key: "blueberry_fruit_tea", label: "藍莓果茶" }
];

export function isKnownAvatarKey(key) {
  return AVATAR_OPTIONS.some((option) => option.key === key);
}

// 已停用或無法辨識的識別鍵會顯示預設頭像，帳號資料不會因此改動。
export function getAvatarOption(key) {
  return AVATAR_OPTIONS.find((option) => option.key === key) ?? AVATAR_OPTIONS[0];
}
