import { StyleSheet, Text, View } from "react-native";
import { maxFontSizeMultiplier, radii, sizes, spacing, typeScale } from "../theme/tokens";
import { getPearlTray } from "../utils/pearlProgress";
import { useThemedStyles } from "../theme/ThemeContext";

const MAX_PEARLS = 30;
const PEARLS_PER_ROW = 10;
const PEARL_SIZE = 16;
const PEARL_GAP = spacing.s8 - 2;

// 大型珍珠托盤（見 docs/ui-style-guide.md）。實心珍珠代表已填滿的格子，2px 空心環代表達到下一級折扣前尚未填滿的格子。
// 目標為 30 杯以內時，每杯對應一顆珍珠。超過 30 杯時，每顆珍珠代表多杯，並以文字說明。
// 畫面一定會顯示確切數字，因此珍珠僅供圖示呈現，並對螢幕閱讀器隱藏。
export function PearlTray({ currentCups, targetCups, participantCount, remainingTimeText }) {
  const styles = useThemedStyles(makeStyles);
  const { count, cupsPerPearl, filled } = getPearlTray(currentCups, targetCups, MAX_PEARLS);
  const rows = getPearlRows(count);
  const hasParticipants = participantCount != null;
  const hasMeta = hasParticipants || Boolean(remainingTimeText);

  return (
    <View style={styles.tray}>
      <View accessible accessibilityLabel={`目前 ${currentCups} 杯，目標 ${targetCups} 杯`} style={styles.headline}>
        <Text maxFontSizeMultiplier={maxFontSizeMultiplier} style={styles.number}>
          {currentCups} / {targetCups}
        </Text>
        <Text style={styles.unit}>杯</Text>
      </View>

      {rows.length > 0 ? (
        <View accessibilityElementsHidden importantForAccessibility="no-hide-descendants" style={styles.pearls}>
          {rows.map((row, rowIndex) => (
            <View key={rowIndex} style={styles.pearlRow}>
              {row.map((index) => (
                <View key={index} style={[styles.pearl, index < filled && styles.filled]} />
              ))}
            </View>
          ))}
        </View>
      ) : null}

      {cupsPerPearl > 1 ? <Text style={styles.caption}>1 顆珍珠 = {cupsPerPearl} 杯</Text> : null}

      {hasMeta ? (
        <View style={styles.metaRow}>
          <Text style={styles.meta}>{hasParticipants ? `${participantCount} 人參與` : ""}</Text>
          {remainingTimeText ? <Text style={styles.meta}>{remainingTimeText}</Text> : null}
        </View>
      ) : null}
    </View>
  );
}

// 將 `count` 顆珍珠平均分列，每列最多 10 顆（12 -> 6 + 6、15 -> 8 + 7、20 -> 10 + 10）。
function getPearlRows(count) {
  if (count < 1) return [];
  const rowCount = Math.ceil(count / PEARLS_PER_ROW);
  const perRow = Math.ceil(count / rowCount);
  return Array.from({ length: rowCount }, (_, row) => {
    const start = row * perRow;
    return Array.from({ length: Math.min(perRow, count - start) }, (_, offset) => start + offset);
  });
}

const makeStyles = (colors) => StyleSheet.create({
  tray: {
    gap: spacing.s16,
    padding: spacing.s20,
    borderRadius: radii.lg,
    backgroundColor: colors.recess
  },
  headline: {
    flexDirection: "row",
    alignItems: "baseline",
    gap: spacing.s8
  },
  number: {
    ...typeScale.pearlNumber,
    color: colors.text
  },
  unit: {
    ...typeScale.body,
    color: colors.textSecondary
  },
  pearls: {
    gap: PEARL_GAP
  },
  pearlRow: {
    flexDirection: "row",
    gap: PEARL_GAP
  },
  pearl: {
    width: PEARL_SIZE,
    height: PEARL_SIZE,
    borderRadius: PEARL_SIZE / 2,
    borderWidth: sizes.stroke,
    borderColor: colors.accent
  },
  filled: {
    backgroundColor: colors.text,
    borderColor: colors.text
  },
  caption: {
    ...typeScale.caption,
    color: colors.textSecondary
  },
  metaRow: {
    flexDirection: "row",
    justifyContent: "space-between",
    gap: spacing.s12
  },
  meta: {
    ...typeScale.bodyDense,
    color: colors.textSecondary
  }
});
