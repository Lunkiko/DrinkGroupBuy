import { StyleSheet, Text, View } from "react-native";
import { radii, sizes, spacing, typeScale } from "../theme/tokens";
import { useThemedStyles } from "../theme/ThemeContext";

// 在奶茶色底板上以一列「標籤 ........ 數值」顯示金額、日期或數量。過長的標籤會換行，以免擠掉數值。
// `emphasis` 標示最重要的一列，例如應付總額。
export function ValueRow({ label, value, emphasis = false }) {
  const styles = useThemedStyles(makeStyles);
  return (
    <View style={styles.row}>
      <Text style={[styles.label, emphasis && styles.emphasisLabel]}>{label}</Text>
      <Text style={[styles.value, emphasis && styles.emphasisValue]}>{value}</Text>
    </View>
  );
}

const makeStyles = (colors) => StyleSheet.create({
  row: {
    minHeight: sizes.tap,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: spacing.s12,
    paddingVertical: spacing.s8,
    paddingHorizontal: spacing.s16,
    borderRadius: radii.sm,
    backgroundColor: colors.recess
  },
  label: {
    ...typeScale.body,
    flex: 1,
    color: colors.textSecondary
  },
  emphasisLabel: {
    color: colors.text,
    fontWeight: typeScale.label.fontWeight
  },
  value: {
    ...typeScale.body,
    fontWeight: typeScale.label.fontWeight,
    textAlign: "right",
    color: colors.text
  },
  emphasisValue: {
    ...typeScale.price
  }
});
