import { StyleSheet, View } from "react-native";
import { radii, sizes, spacing } from "../theme/tokens";
import { getFilledPearls } from "../utils/pearlProgress";
import { useThemedStyles } from "../theme/ThemeContext";

const PEARL_COUNT = 5;

// 卡片使用的迷你珍珠進度條。每顆珍珠代表距離 `target` 杯的五分之一進度。
// 旁邊永遠會標示確切杯數，因此珍珠僅供圖示呈現，並對螢幕閱讀器隱藏，避免重複朗讀進度。
// `capsule` 會在珍珠下方加入淺棕色膠囊形底板（首頁卡片使用），省略時只顯示珍珠。
export function PearlStrip({ current, target, capsule = false }) {
  const styles = useThemedStyles(makeStyles);
  const filled = getFilledPearls(current, target, PEARL_COUNT);

  return (
    <View
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      style={[styles.strip, capsule && styles.capsule]}
    >
      {Array.from({ length: PEARL_COUNT }, (_, index) => (
        <View key={index} style={[styles.pearl, index < filled && styles.filled]} />
      ))}
    </View>
  );
}

const makeStyles = (colors) => StyleSheet.create({
  strip: {
    flexDirection: "row",
    alignItems: "center",
    gap: spacing.s4
  },
  capsule: {
    alignSelf: "flex-start",
    minHeight: 28,
    paddingHorizontal: spacing.s12,
    borderRadius: radii.pill,
    backgroundColor: colors.recess
  },
  pearl: {
    width: 10,
    height: 10,
    borderRadius: 5,
    borderWidth: sizes.stroke,
    borderColor: colors.accent
  },
  filled: {
    backgroundColor: colors.text,
    borderColor: colors.text
  }
});
