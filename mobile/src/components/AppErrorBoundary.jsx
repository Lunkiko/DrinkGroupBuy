import { Component } from "react";
import { StyleSheet, Text, View } from "react-native";
import { spacing, typeScale } from "../theme/tokens";
import { useThemedStyles } from "../theme/ThemeContext";
import { PrimaryButton } from "./PrimaryButton";

// 畫面渲染時丟出錯誤，React 會卸載整個元件樹，App 只剩空白或直接閃退。這裡改顯示可重試的說明畫面。
// 只攔得到渲染過程的錯誤；事件處理、非同步工作與原生層閃退不在範圍內，也不會回報給任何服務。
export class AppErrorBoundary extends Component {
  state = { hasError: false };

  static getDerivedStateFromError() {
    return { hasError: true };
  }

  render() {
    if (!this.state.hasError) return this.props.children;
    return <ErrorFallback onRetry={() => this.setState({ hasError: false })} />;
  }
}

function ErrorFallback({ onRetry }) {
  const styles = useThemedStyles(makeStyles);
  return (
    <View style={styles.container}>
      <Text accessibilityRole="header" style={styles.title}>畫面發生錯誤</Text>
      <Text style={styles.message}>請按「重新載入」。如果還是一樣，請完全關閉 App 後再開啟。付款或訂單結果請以「我的訂單」為準。</Text>
      <PrimaryButton label="重新載入" onPress={onRetry} />
    </View>
  );
}

const makeStyles = (colors) => StyleSheet.create({
  container: { flex: 1, justifyContent: "center", padding: spacing.s20, gap: spacing.s16, backgroundColor: colors.page },
  title: { ...typeScale.screenTitle, color: colors.text, textAlign: "center" },
  message: { ...typeScale.body, color: colors.textSecondary, textAlign: "center" }
});
