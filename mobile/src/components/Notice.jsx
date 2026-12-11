import { StyleSheet, Text, View } from "react-native";
import { radii, spacing, typeScale } from "../theme/tokens";
import { useTheme } from "../theme/ThemeContext";
import { StatusMark } from "./StatusMark";

const MARK_SIZE = 14;

// 帶色底的訊息框同時使用 theme/tokens.js 中的色調和自繪標記，讓使用者也能透過圖形辨識含意。
// `title` 和 `message` 是選填文字。`children` 是顯示在下方的附加元素，例如重試按鈕。
// 額外屬性（accessibilityRole="alert"、accessibilityLiveRegion 等）會傳給根層 View。
export function Notice({ tone = "info", title, message, children, ...rest }) {
  const { tones } = useTheme();
  const { bg, fg, mark } = tones[tone] ?? tones.info;

  return (
    <View style={[styles.box, { backgroundColor: bg }]} {...rest}>
      <View style={styles.markSlot}>
        <StatusMark mark={mark} color={fg} />
      </View>
      <View style={styles.content}>
        {title ? <Text style={[styles.title, { color: fg }]}>{title}</Text> : null}
        {message ? <Text style={[styles.message, { color: fg }]}>{message}</Text> : null}
        {children}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  box: {
    flexDirection: "row",
    alignItems: "flex-start",
    gap: spacing.s12,
    paddingVertical: spacing.s12,
    paddingHorizontal: spacing.s16,
    borderRadius: radii.sm
  },
  // 將 14px 標記對齊第一行文字的垂直中央。
  markSlot: {
    marginTop: (typeScale.bodyDense.lineHeight - MARK_SIZE) / 2
  },
  content: {
    flex: 1,
    gap: spacing.s8
  },
  title: {
    ...typeScale.bodyDense,
    fontWeight: typeScale.label.fontWeight
  },
  message: {
    ...typeScale.bodyDense
  }
});
