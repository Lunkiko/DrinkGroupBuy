import { StatusBar } from "expo-status-bar";
import { Platform, StyleSheet, View } from "react-native";
import { GestureHandlerRootView } from "react-native-gesture-handler";
import { SafeAreaProvider, SafeAreaView } from "react-native-safe-area-context";
import { AppErrorBoundary } from "./src/components/AppErrorBoundary";
import { AppNavigator } from "./src/navigation/RootNavigator";
import { ThemeProvider, useTheme } from "./src/theme/ThemeContext";

export default function App() {
  return (
    <ThemeProvider>
      <AppErrorBoundary>
        <AppShell />
      </AppErrorBoundary>
    </ThemeProvider>
  );
}

function AppShell() {
  const { colors, isDark } = useTheme();
  // 狀態列和系統導覽列後方的安全區域留白採用頁面底色。
  const pageColor = colors.page;

  const app = (
    // react-navigation 的原生堆疊和底部頁籤內部使用 react-native-gesture-handler 處理滑動返回和頁籤點按回饋，
    // 因此必須在整個 App 上層放置這個根層容器。
    <GestureHandlerRootView style={styles.safeArea}>
      <SafeAreaProvider>
        <SafeAreaView style={[styles.safeArea, { backgroundColor: pageColor }]} edges={["top", "bottom", "left", "right"]}>
          <StatusBar style={isDark ? "light" : "dark"} backgroundColor={pageColor} translucent={false} />
          <AppNavigator />
        </SafeAreaView>
      </SafeAreaProvider>
    </GestureHandlerRootView>
  );

  if (Platform.OS === "web") {
    return (
      <View style={styles.webPreview}>
        <style>{`
          .drink-group-buy-map-label {
            margin-top: 10px;
            padding: 3px 6px;
            border-radius: 6px;
            background: rgba(255, 255, 255, 0.96);
            box-shadow: 0 2px 6px rgba(15, 23, 42, 0.22);
            white-space: nowrap;
          }
        `}</style>
        <View style={[styles.phoneFrame, { backgroundColor: pageColor }]}>
          {app}
        </View>
      </View>
    );
  }

  return (
    app
  );
}

const styles = StyleSheet.create({
  safeArea: {
    flex: 1
  },
  webPreview: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: "#111827",
    padding: 20
  },
  phoneFrame: {
    width: 390,
    height: 820,
    maxHeight: "100%",
    borderRadius: 30,
    overflow: "hidden",
    borderWidth: 3,
    borderColor: "#020617",
    shadowColor: "#000000",
    shadowOpacity: 0.35,
    shadowRadius: 28,
    shadowOffset: { width: 0, height: 12 }
  }
});
