// 將儲存的頭像識別鍵對應到 App 內建的飲料圖片。

import { Image } from "react-native";
import { getAvatarOption } from "./avatarOptions";

export { AVATAR_OPTIONS, isKnownAvatarKey } from "./avatarOptions";

const AVATAR_IMAGES = {
  bubble_tea: require("../../assets/avatars/bubble_tea-v2.png"),
  pudding_milk_tea: require("../../assets/avatars/pudding_milk_tea-v2.png"),
  milk_foam_black_tea: require("../../assets/avatars/milk_foam_black_tea-v2.png"),
  lemon_black_tea: require("../../assets/avatars/lemon_black_tea-v2.png"),
  mango_smoothie: require("../../assets/avatars/mango_smoothie-v2.png"),
  honey_lemon: require("../../assets/avatars/honey_lemon-v2.png"),
  white_peach_oolong: require("../../assets/avatars/white_peach_oolong-v2.png"),
  pomelo_qing_tea: require("../../assets/avatars/pomelo_qing_tea-v2.png"),
  jasmine_green_tea: require("../../assets/avatars/jasmine_green_tea-v2.png"),
  high_mountain_tea: require("../../assets/avatars/high_mountain_tea-v2.png"),
  matcha_latte: require("../../assets/avatars/matcha_latte-v2.png"),
  strawberry_milk: require("../../assets/avatars/strawberry_milk-v2.png"),
  hibiscus_tea: require("../../assets/avatars/hibiscus_tea-v2.png"),
  taro_milk: require("../../assets/avatars/taro_milk-v2.png"),
  grape_fruit_tea: require("../../assets/avatars/grape_fruit_tea-v2.png"),
  blueberry_fruit_tea: require("../../assets/avatars/blueberry_fruit_tea-v2.png"),
};

export function DrinkAvatarArt({ avatarKey, size = 72 }) {
  const option = getAvatarOption(avatarKey);
  const source = AVATAR_IMAGES[option.key];
  const label = option.label;
  return (
    <Image
      accessibilityLabel={label}
      accessibilityRole="image"
      source={source}
      resizeMethod="resize"
      style={{ width: size, height: size, borderRadius: size / 2 }}
    />
  );
}
