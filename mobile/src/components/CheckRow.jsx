import { Pressable, StyleSheet, Text, View } from "react-native";
import { radii, sizes, spacing, typeScale } from "../theme/tokens";
import { useThemedStyles } from "../theme/ThemeContext";

const BOX = 24;

// 整列都可點按，核取方塊由 View 繪製。整列提供 44px 的點按區域。
// `children` 是標籤，可傳入字串，若標籤需要多種樣式，也可傳入自訂元素。
export function CheckRow({ checked, onToggle, disabled = false, children }) {
  const styles = useThemedStyles(makeStyles);
  return (
    <Pressable
      accessibilityRole="checkbox"
      accessibilityState={{ checked, disabled }}
      disabled={disabled}
      onPress={onToggle}
      style={({ pressed }) => [styles.row, disabled && styles.disabled, pressed && !disabled && styles.pressed]}
    >
      <View style={[styles.box, checked && styles.boxChecked]}>{checked ? <View style={styles.tick} /> : null}</View>
      <View style={styles.content}>{typeof children === "string" ? <Text style={styles.text}>{children}</Text> : children}</View>
    </Pressable>
  );
}

const makeStyles = (colors) => StyleSheet.create({
  row: {
    minHeight: sizes.tap,
    flexDirection: "row",
    alignItems: "flex-start",
    gap: spacing.s12,
    paddingVertical: spacing.s8
  },
  disabled: {
    opacity: 0.5
  },
  pressed: {
    opacity: 0.8
  },
  box: {
    width: BOX,
    height: BOX,
    borderRadius: radii.xs,
    borderWidth: sizes.stroke,
    borderColor: colors.lineInput,
    backgroundColor: colors.page
  },
  boxChecked: {
    borderColor: colors.accent,
    backgroundColor: colors.accent
  },
  // 勾號由旋轉 45 度的 L 形繪製，置於方框中央略偏上，與狀態標記的位置一致。
  tick: {
    position: "absolute",
    left: 7,
    top: 3,
    width: 6,
    height: 11,
    borderRightWidth: sizes.stroke,
    borderBottomWidth: sizes.stroke,
    borderColor: colors.onAccent,
    transform: [{ rotate: "45deg" }]
  },
  content: {
    flex: 1
  },
  text: {
    ...typeScale.body,
    color: colors.text
  }
});
