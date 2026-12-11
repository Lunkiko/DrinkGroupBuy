import { StyleSheet, Text, View } from "react-native";
import { maxFontSizeMultiplier, radii, spacing, typeScale } from "../theme/tokens";
import { useTheme } from "../theme/ThemeContext";
import { StatusMark } from "./StatusMark";
import { RecruitingBadge } from "./RecruitingBadge";

// 狀態樣式的膠囊形標籤，使用 theme/tokens.js 的色調、自繪標記，並一律顯示標籤文字。
export function TonePill({ tone = "neutral", label }) {
  const { tones } = useTheme();
  const { bg, fg, mark } = tones[tone] ?? tones.neutral;

  if (label === "招募中") return <RecruitingBadge />;

  return (
    <View style={[styles.pill, { backgroundColor: bg }]}>
      <StatusMark mark={mark} color={fg} />
      <Text numberOfLines={1} maxFontSizeMultiplier={maxFontSizeMultiplier} style={[styles.label, { color: fg }]}>
        {label}
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({
  pill: {
    flexDirection: "row",
    alignItems: "center",
    alignSelf: "flex-start",
    flexShrink: 0,
    gap: spacing.s8,
    minHeight: 28,
    paddingHorizontal: spacing.s12,
    borderRadius: radii.pill
  },
  label: {
    ...typeScale.label
  }
});
