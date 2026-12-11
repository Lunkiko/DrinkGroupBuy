// 編輯顧客的公開暱稱和頭像，再將兩個值一起送出。

import { useEffect, useRef, useState } from "react";
import { Modal, Platform, Pressable, StyleSheet, Text, TextInput, View } from "react-native";
import { Ionicons } from "@expo/vector-icons";
import { AvatarPickerModal } from "./AvatarPickerModal";
import { DrinkAvatarArt } from "./DrinkAvatarArt";
import { PrimaryButton } from "./PrimaryButton";
import { useTheme, useThemedStyles } from "../theme/ThemeContext";
import { maxFontSizeMultiplier, radii, sizes, spacing, typeScale } from "../theme/tokens";

export function ProfileEditModal({ visible, displayAlias, avatarKey, saving, onClose, onSave }) {
  const styles = useThemedStyles(makeStyles);
  const { colors } = useTheme();
  const [draftAlias, setDraftAlias] = useState(displayAlias);
  const [draftAvatarKey, setDraftAvatarKey] = useState(avatarKey);
  const [pickerOpen, setPickerOpen] = useState(false);
  const [error, setError] = useState("");
  const wasVisibleRef = useRef(false);
  const savingRef = useRef(false);

  useEffect(() => {
    if (visible && !wasVisibleRef.current) {
      setDraftAlias(displayAlias);
      setDraftAvatarKey(avatarKey);
      setPickerOpen(false);
      setError("");
    }
    wasVisibleRef.current = visible;
  }, [visible, displayAlias, avatarKey]);

  if (!visible && Platform.OS === "web") return null;

  const handleClose = () => {
    if (pickerOpen) {
      setPickerOpen(false);
      return;
    }
    onClose();
  };

  const handleSave = async () => {
    if (savingRef.current) return;
    const nextAlias = draftAlias.trim();
    if (!nextAlias) {
      setError("請輸入暱稱。");
      return;
    }
    savingRef.current = true;
    try {
      await onSave({ displayAlias: nextAlias, avatarKey: draftAvatarKey });
    } catch (err) {
      setError(err?.message || "儲存失敗，請稍後再試。");
    } finally {
      savingRef.current = false;
    }
  };

  const content = (
    <View style={styles.overlay}>
      <Pressable accessibilityRole="button" accessibilityLabel="關閉編輯會員資料視窗" onPress={handleClose} style={styles.backdrop} />
      <View style={styles.panel}>
        <View style={styles.header}>
          <Text accessibilityRole="header" style={styles.title}>編輯會員資料</Text>
          <Pressable accessibilityRole="button" accessibilityLabel="關閉" onPress={handleClose} style={styles.closeButton}>
            <Ionicons name="close" size={22} color={colors.textSecondary} />
          </Pressable>
        </View>
        <View style={styles.photoSection}>
          <View style={styles.avatarWrap}>
            {draftAvatarKey ? (
              <DrinkAvatarArt avatarKey={draftAvatarKey} size={76} />
            ) : (
              <View style={styles.avatarFallback}>
                <Text maxFontSizeMultiplier={maxFontSizeMultiplier} style={styles.avatarFallbackText}>{(draftAlias.trim() || "會").slice(0, 1)}</Text>
              </View>
            )}
            <Pressable accessibilityRole="button" accessibilityLabel="選擇頭像" accessibilityState={{ expanded: pickerOpen }} hitSlop={8} onPress={() => setPickerOpen((open) => !open)} style={styles.photoEditBadge}>
              <Ionicons name="pencil" size={18} color={colors.accentInk} />
            </Pressable>
          </View>
          <Text style={styles.photoHint}>點擊鉛筆從頭像庫選擇</Text>
        </View>
        <View style={styles.field}>
          <Text style={styles.label}>暱稱</Text>
          <TextInput
            accessibilityLabel="暱稱"
            autoCapitalize="none"
            maxLength={20}
            onChangeText={(value) => { setDraftAlias(value); setError(""); }}
            placeholder="請輸入暱稱"
            placeholderTextColor={colors.textSecondary}
            style={styles.input}
            value={draftAlias}
          />
          <Text style={styles.helper}>最多 20 個字</Text>
        </View>
        {error ? <Text accessibilityRole="alert" style={styles.error}>{error}</Text> : null}
        <View style={styles.actions}>
          <PrimaryButton disabled={saving} label="取消" variant="secondary" onPress={handleClose} style={styles.actionButton} />
          <PrimaryButton disabled={saving} label={saving ? "儲存中…" : "儲存"} onPress={handleSave} style={styles.actionButton} />
        </View>
      </View>
      <AvatarPickerModal
        onClose={() => setPickerOpen(false)}
        onSelect={(key) => { setDraftAvatarKey(key); setPickerOpen(false); }}
        selectedKey={draftAvatarKey}
        visible={pickerOpen}
      />
    </View>
  );

  if (Platform.OS === "web") return <View style={StyleSheet.absoluteFillObject}>{content}</View>;
  return <Modal visible={visible} transparent animationType="fade" onRequestClose={handleClose}>{content}</Modal>;
}

const makeStyles = (colors) => StyleSheet.create({
  overlay: { flex: 1, justifyContent: "center", paddingHorizontal: spacing.s20 },
  backdrop: { ...StyleSheet.absoluteFillObject, backgroundColor: colors.text, opacity: 0.45 },
  panel: { width: "100%", minHeight: "60%", maxHeight: "88%", gap: spacing.s16, padding: spacing.s20, borderWidth: sizes.stroke, borderColor: colors.lineDecor, borderRadius: radii.lg, backgroundColor: colors.page },
  header: { minHeight: sizes.tap, flexDirection: "row", alignItems: "center", justifyContent: "space-between" },
  title: { ...typeScale.screenTitle, color: colors.text },
  closeButton: { width: sizes.tap, height: sizes.tap, alignItems: "center", justifyContent: "center" },
  field: { gap: spacing.s8 },
  label: { ...typeScale.sectionTitle, color: colors.text },
  photoSection: { alignItems: "center", gap: spacing.s8 },
  avatarWrap: { width: 84, height: 84 },
  avatarFallback: { width: 76, height: 76, borderRadius: radii.pill, alignItems: "center", justifyContent: "center", backgroundColor: colors.recess },
  avatarFallbackText: { ...typeScale.screenTitle, color: colors.text },
  photoEditBadge: { position: "absolute", right: 0, bottom: 0, width: 36, height: 36, alignItems: "center", justifyContent: "center", borderWidth: sizes.stroke, borderColor: colors.accent, borderRadius: radii.pill, backgroundColor: colors.page },
  photoHint: { ...typeScale.caption, color: colors.textSecondary, textAlign: "center" },
  input: { minHeight: sizes.buttonHeight, paddingHorizontal: spacing.s16, borderWidth: sizes.stroke, borderColor: colors.lineInput, borderRadius: radii.sm, color: colors.text, backgroundColor: colors.page, ...typeScale.body },
  helper: { ...typeScale.caption, color: colors.textSecondary },
  error: { ...typeScale.bodyDense, color: colors.warmInk },
  actions: { flexDirection: "row", gap: spacing.s8 },
  actionButton: { flex: 1 }
});
