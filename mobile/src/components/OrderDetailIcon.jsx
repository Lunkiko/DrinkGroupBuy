// 將訂單詳情的圖示名稱對應到套用主題的裝飾性 Ionicons。

import { Ionicons } from "@expo/vector-icons";
import { useTheme } from "../theme/ThemeContext";

const ICON_NAMES = {
  store: "storefront-outline",
  pin: "location-outline",
  phone: "call-outline",
  clock: "time-outline",
  calendar: "calendar-outline",
  people: "people-outline",
  receipt: "receipt-outline"
};

export function OrderDetailIcon({ name, size = 24, color }) {
  const { colors } = useTheme();
  const iconName = ICON_NAMES[name];
  if (!iconName) return null;
  return <Ionicons name={iconName} size={size} color={color ?? colors.accent} accessibilityElementsHidden importantForAccessibility="no-hide-descendants" />;
}
