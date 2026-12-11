import { Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import { maxFontSizeMultiplier, sizes, spacing, typeScale } from "../theme/tokens";
import { useThemedStyles } from "../theme/ThemeContext";

// 各畫面的共用頁面容器。可在可捲動內容上方加上標題列（返回箭頭、標題和右側元素，見 docs/ui-style-guide.md）。
export function MobileScreen({ title, subtitle, children, onBack, backLabel = "返回", headerRight = null, scrollRef = null, onScroll = null }) {
  const styles = useThemedStyles(makeStyles);
  const hasHeader = Boolean(onBack || title || subtitle || headerRight);

  return (
    <ScrollView ref={scrollRef} onScroll={onScroll} scrollEventThrottle={onScroll ? 16 : 0} style={styles.screen} contentContainerStyle={styles.content}>
      {hasHeader ? (
        <View style={styles.header}>
          <View style={styles.titleRow}>
            {onBack ? (
              <Pressable
                accessibilityLabel={backLabel}
                accessibilityRole="button"
                onPress={onBack}
                style={({ pressed }) => [styles.back, pressed && styles.pressed]}
              >
                <View style={styles.arrow} />
              </Pressable>
            ) : null}
            <View style={styles.titleWrap}>
              {title ? (
                <Text accessibilityRole="header" maxFontSizeMultiplier={maxFontSizeMultiplier} style={styles.title}>
                  {title}
                </Text>
              ) : null}
            </View>
            {headerRight ? <View style={styles.headerRight}>{headerRight}</View> : null}
          </View>
          {subtitle ? <Text style={styles.subtitle}>{subtitle}</Text> : null}
        </View>
      ) : null}
      {children}
    </ScrollView>
  );
}

export function Section({ title, children, titleStyle, headerRight = null }) {
  const styles = useThemedStyles(makeStyles);
  const titleNode = (
    <Text accessibilityRole="header" style={[styles.sectionTitle, headerRight && styles.sectionHeaderTitle, titleStyle]}>
      {title}
    </Text>
  );
  return (
    <View style={styles.section}>
      {headerRight ? <View style={styles.sectionHeader}>{titleNode}{headerRight}</View> : titleNode}
      {children}
    </View>
  );
}

const makeStyles = (colors) => StyleSheet.create({
  screen: {
    backgroundColor: colors.page
  },
  content: {
    gap: spacing.s24,
    paddingHorizontal: spacing.s20,
    paddingTop: spacing.s8,
    paddingBottom: spacing.s20
  },
  header: {
    gap: spacing.s4
  },
  titleRow: {
    minHeight: sizes.tap,
    flexDirection: "row",
    alignItems: "center",
    gap: spacing.s8
  },
  back: {
    width: sizes.tap,
    height: sizes.tap,
    marginLeft: -spacing.s12,
    alignItems: "center",
    justifyContent: "center"
  },
  arrow: {
    width: 10,
    height: 10,
    borderColor: colors.text,
    borderTopWidth: sizes.stroke,
    borderRightWidth: sizes.stroke,
    transform: [{ rotate: "-135deg" }]
  },
  pressed: {
    opacity: 0.75
  },
  titleWrap: {
    flex: 1
  },
  // 膠囊形按鈕等小型控制項用 alignSelf: flex-start 按自身尺寸顯示。
  // 缺少這個容器時，它們會貼在該列頂端，無法與標題水平對齊。
  headerRight: {
    alignSelf: "center"
  },
  title: {
    ...typeScale.screenTitle,
    color: colors.text
  },
  subtitle: {
    ...typeScale.body,
    color: colors.textSecondary
  },
  section: {
    gap: spacing.s12
  },
  sectionHeader: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: spacing.s8
  },
  sectionHeaderTitle: {
    flex: 1
  },
  sectionTitle: {
    ...typeScale.sectionTitle,
    color: colors.text
  }
});
