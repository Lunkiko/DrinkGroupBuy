import { Pressable, StyleSheet, Text } from "react-native";
import { sizes, spacing, typeScale } from "../theme/tokens";
import { useThemedStyles } from "../theme/ThemeContext";

// 主要按鈕使用實心強調色，次要按鈕使用頁面底色和 2px 邊框（見 docs/ui-style-guide.md）。
export function PrimaryButton({ label, onPress, variant = "primary", style, disabled = false }) {
  const styles = useThemedStyles(makeStyles);
  const secondary = variant === "secondary";

  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ disabled }}
      disabled={disabled}
      onPress={onPress}
      style={({ pressed }) => [
        styles.button,
        secondary && styles.secondary,
        disabled && (secondary ? styles.secondaryDisabled : styles.disabled),
        style,
        pressed && !disabled && styles.pressed
      ]}
    >
      <Text style={[styles.label, secondary && styles.secondaryLabel, disabled && styles.disabledLabel]}>{label}</Text>
    </Pressable>
  );
}

// 主要與次要按鈕都保留相同的 2px 邊框，讓兩者尺寸完全一致。
const makeStyles = (colors) => StyleSheet.create({
  button: {
    minHeight: sizes.buttonHeight,
    borderRadius: sizes.buttonRadius,
    borderWidth: sizes.stroke,
    borderColor: colors.accent,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: colors.accent,
    paddingHorizontal: spacing.s20
  },
  secondary: {
    backgroundColor: colors.page
  },
  disabled: {
    borderColor: colors.recess,
    backgroundColor: colors.recess
  },
  secondaryDisabled: {
    borderColor: colors.lineDecor
  },
  pressed: {
    opacity: 0.8
  },
  label: {
    ...typeScale.button,
    color: colors.onAccent,
    textAlign: "center",
    // 文字佔滿按鈕寬度，不依賴量測出的字寬。只靠右邊留白時，三星平板上「退款」仍只顯示「退」。
    alignSelf: "stretch",
    // 在 Android，粗體中文字若太靠近按鈕圓角，最後一字可能被裁切，因為粗體字實際寬度可能超過 Yoga 的量測值。
    // 右邊多留幾個像素可避免「選擇飲料並加入」被截成「選擇飲料並加」。
    paddingRight: spacing.s4
  },
  secondaryLabel: {
    color: colors.accentInk
  },
  disabledLabel: {
    color: colors.textSecondary
  }
});
