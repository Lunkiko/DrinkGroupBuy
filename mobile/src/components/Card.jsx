import { Pressable, StyleSheet, View } from "react-native";
import { radii, sizes, spacing } from "../theme/tokens";
import { useThemedStyles } from "../theme/ThemeContext";

// 顧客卡片為白底，搭配 2px 裝飾邊框（見 docs/ui-style-guide.md）。`compact` 使用較小的清單列尺寸，
// `tone="recess"` 則使用實心底色且不顯示邊框。傳入 `onPress` 可讓整張卡片變成一個按鈕。
// 額外屬性（accessibilityLabel、testID 等）會傳給根層 View。
export function Card({ children, onPress, compact = false, tone = "plain", style, ...rest }) {
  const styles = useThemedStyles(makeStyles);
  const cardStyle = [styles.card, compact && styles.compact, tone === "recess" && styles.recess, style];

  if (!onPress) {
    return (
      <View style={cardStyle} {...rest}>
        {children}
      </View>
    );
  }

  return (
    <Pressable
      accessibilityRole="button"
      onPress={onPress}
      style={({ pressed }) => [...cardStyle, pressed && styles.pressed]}
      {...rest}
    >
      {children}
    </Pressable>
  );
}

const makeStyles = (colors) => StyleSheet.create({
  card: {
    gap: spacing.s8,
    padding: spacing.s20,
    borderRadius: radii.lg,
    borderWidth: sizes.stroke,
    borderColor: colors.lineDecor,
    backgroundColor: colors.page
  },
  compact: {
    gap: spacing.s4,
    padding: spacing.s16,
    borderRadius: radii.md,
    minHeight: 56
  },
  // 邊框盒與一般卡片相同，兩種卡片堆疊時會對齊。
  recess: {
    borderColor: colors.recess,
    backgroundColor: colors.recess
  },
  pressed: {
    opacity: 0.8
  }
});
