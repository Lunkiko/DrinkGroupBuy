// 提供即時地圖共用的進度標記、篩選圖示和使用者位置指示器。

import { StyleSheet, Text, View } from "react-native";
import { Ionicons } from "@expo/vector-icons";
import { useTheme, useThemedStyles } from "../theme/ThemeContext";
import { radii, sizes, spacing, typeScale } from "../theme/tokens";
import { RecruitingBadge } from "./RecruitingBadge";

export function MapStoreProgress({ active, progressText }) {
  const styles = useThemedStyles(makeStyles);
  if (!active) return <Text style={styles.storeProgress}>目前沒有招募中團購</Text>;

  const cupProgress = /^(\d+\/\d+)\s*杯$/.exec(progressText || "");
  return (
    <View style={styles.storeProgressRow}>
      <RecruitingBadge compact />
      <Text style={styles.progressNumber} numberOfLines={1}>{cupProgress ? cupProgress[1] : progressText}</Text>
      {cupProgress ? <Text style={styles.progressUnit}>杯</Text> : null}
    </View>
  );
}

export function MapFilterGlyph() {
  const { colors } = useTheme();
  return <Ionicons name="options-outline" size={20} color={colors.accentInk} accessibilityLabel="篩選圖示" />;
}

export function MapUserLocationDot() {
  const styles = useThemedStyles(makeStyles);
  return (
    <View collapsable={false} pointerEvents="none" style={styles.userLocation}>
      <View style={styles.userLocationHalo} />
      <View style={styles.userLocationCore} />
    </View>
  );
}

const makeStyles = (colors) => StyleSheet.create({
  storeProgress: { ...typeScale.caption, color: colors.textSecondary },
  storeProgressRow: { flexDirection: "row", alignItems: "center", gap: spacing.s4 },
  progressNumber: { ...typeScale.caption, color: colors.accentInk, fontWeight: "700" },
  progressUnit: { ...typeScale.caption, color: colors.textSecondary, fontWeight: "400" },
  userLocation: { width: 28, height: 28, alignItems: "center", justifyContent: "center" },
  userLocationHalo: { position: "absolute", width: 28, height: 28, borderRadius: radii.pill, backgroundColor: colors.accent, opacity: 0.18 },
  userLocationCore: { width: 16, height: 16, borderRadius: radii.pill, borderWidth: sizes.stroke, borderColor: colors.locationRing, backgroundColor: colors.accent },
});
