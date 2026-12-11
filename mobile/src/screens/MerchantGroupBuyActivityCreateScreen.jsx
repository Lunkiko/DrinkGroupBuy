import { useState } from "react";
import { Platform, Pressable, StyleSheet, Text, TextInput, View } from "react-native";
import { MobileScreen, Section } from "../components/MobileScreen";
import { PrimaryButton } from "../components/PrimaryButton";
import { createGroupBuyActivity } from "../utils/apiClient";
import { getBusinessNow } from "../utils/businessTime";
import { createDeadlineIsoFromInput, getDefaultDeadlineInput } from "../utils/deadlineTime";
import {
  mapGroupBuyActivityCreateError,
  validateGroupBuyActivityTierDrafts
} from "../utils/groupBuyActivityErrors";
import { parseDealFactorToDiscountPercent } from "../utils/discountPercentFormat";
import { useTheme, useThemedStyles } from "../theme/ThemeContext";

const NativeDateTimePicker = Platform.OS === "web"
  ? null
  : require("@react-native-community/datetimepicker").default;

const MAX_ACTIVITY_DEADLINE_MS = 24 * 60 * 60 * 1000;
const MIN_PICKUP_AFTER_DEADLINE_MS = 30 * 60 * 1000;
const DEFAULT_PICKUP_AFTER_DEADLINE_MS = 30 * 60 * 1000;

const DEFAULT_TITLE = "離峰優惠團購";
const DEFAULT_NOTICES = "截止前可修改或退出";
const buildDefaultTiers = () => [
  { id: "tier-draft-1", cups: "10", dealFactor: "9" },
  { id: "tier-draft-2", cups: "20", dealFactor: "8.5" },
  { id: "tier-draft-3", cups: "30", dealFactor: "8" }
];

// null 代表不通知。商家須主動選擇才會通知附近顧客。
const NOTIFY_RADIUS_OPTIONS = [
  { value: null, label: "不通知" },
  { value: 1, label: "1km" },
  { value: 2, label: "2km" },
  { value: 3, label: "3km" }
];

export function MerchantGroupBuyActivityCreateScreen({ navigation, actions, selectedMerchantStoreId }) {
  const styles = useThemedStyles(makeStyles);
  const initialDeadlineDate = new Date(createDeadlineIsoFromInput(getDefaultDeadlineInput()));
  const [title, setTitle] = useState(DEFAULT_TITLE);
  const [tiers, setTiers] = useState(buildDefaultTiers);
  const [deadlineDate, setDeadlineDate] = useState(initialDeadlineDate);
  const [pickupStartDate, setPickupStartDate] = useState(() => getDefaultPickupStartDate(initialDeadlineDate));
  const [notices, setNotices] = useState(DEFAULT_NOTICES);
  const [notifyRadiusKm, setNotifyRadiusKm] = useState(null);
  const [submitMessage, setSubmitMessage] = useState("");
  const [submitMessageKind, setSubmitMessageKind] = useState("success");
  const [submitting, setSubmitting] = useState(false);
  const [tierErrors, setTierErrors] = useState({});
  const deadlineLimit = getDeadlineLimit();

  // 此畫面同時註冊為可從儀表板推入的畫面及 MerchantCreateTab 的根畫面，可直接從頁籤列點入。
  // 從儀表板推入時，可退出到堆疊中上一條路由。作為頁籤根畫面時沒有上一條路由，儀表板位於另一個頁籤。
  const goToDashboard = () => {
    if (navigation.getState().routes.length > 1) {
      navigation.goBack();
      return;
    }
    navigation.navigate("MerchantTabs", {
      screen: "MerchantDashboardTab",
      params: { screen: "merchantDashboard" }
    });
  };

  // 離開後頁籤仍會掛載此畫面，因此填寫完成後必須清空表單。
  // 否則下次進入會顯示舊值，再次送出時會建立重複活動。
  const resetForm = () => {
    const nextDeadlineDate = new Date(createDeadlineIsoFromInput(getDefaultDeadlineInput()));
    setTitle(DEFAULT_TITLE);
    setTiers(buildDefaultTiers());
    setDeadlineDate(nextDeadlineDate);
    setPickupStartDate(getDefaultPickupStartDate(nextDeadlineDate));
    setNotices(DEFAULT_NOTICES);
    setNotifyRadiusKm(null);
    setSubmitMessage("");
    setSubmitMessageKind("success");
    setTierErrors({});
  };

  const handleDeadlineChange = (nextDate) => {
    setDeadlineDate(nextDate);
    setPickupStartDate(getDefaultPickupStartDate(nextDate));
  };

  const updateTier = (tierId, field, value) => {
    setTiers((items) => items.map((tier) => (
      tier.id === tierId ? { ...tier, [field]: value } : tier
    )));
    setTierErrors((current) => {
      if (!current[tierId]) return current;
      const next = { ...current };
      delete next[tierId];
      return next;
    });
  };

  const addTier = () => {
    const previousTier = tiers[tiers.length - 1];
    const nextCups = (Number(previousTier?.cups) || 20) + 10;
    // 新增的級距預設比前一級提供更低的折數。杯數門檻愈高，折扣須嚴格優於前一級，
    // 見 validateDiscountTierConfiguration 的 tier_discount_percent_not_increasing 檢查。折數最低為 1 折（折抵 90%）。
    const nextDealFactor = Math.max((Number(previousTier?.dealFactor) || 10) - 1, 1);
    setTiers((items) => [
      ...items,
      {
        id: `tier-draft-${Date.now()}`,
        cups: String(nextCups),
        dealFactor: String(nextDealFactor)
      }
    ]);
  };

  const removeTier = (tierId) => {
    setTiers((items) => items.filter((tier) => tier.id !== tierId));
    setTierErrors((current) => {
      if (!current[tierId]) return current;
      const next = { ...current };
      delete next[tierId];
      return next;
    });
  };

  async function handleCreateGroupBuyActivity() {
    if (submitting) return;
    setSubmitting(true);
    setSubmitMessage("");
    setSubmitMessageKind("success");
    setTierErrors({});

    const tierValidation = validateGroupBuyActivityTierDrafts(tiers);
    if (!tierValidation.valid) {
      setTierErrors(tierValidation.tierErrors);
      setSubmitMessageKind("error");
      setSubmitMessage(tierValidation.message);
      setSubmitting(false);
      return;
    }

    // 僅供開發或測試使用。取得操作人員可能剛在開發主控台調快的營業時鐘，
    // 避免用戶端使用過時的時間快照而被伺服器依新時間判定為「已過去」。開發模式以外不執行此操作，見 useDevBusinessTime 的 `enabled` 檢查。
    await actions.refreshBusinessTime?.();
    const startDate = getBusinessNow();
    const deadlineError = getDeadlineValidationError(startDate, deadlineDate);
    if (deadlineError) {
      setSubmitMessageKind("error");
      setSubmitMessage(deadlineError);
      setSubmitting(false);
      return;
    }
    const pickupError = getPickupValidationError(deadlineDate, pickupStartDate);
    if (pickupError) {
      setSubmitMessageKind("error");
      setSubmitMessage(pickupError);
      setSubmitting(false);
      return;
    }

    const startTime = startDate.toISOString();
    const deadlineAt = deadlineDate.toISOString();
    const pickupStartAt = pickupStartDate.toISOString();
    try {
      const activity = await createGroupBuyActivity({
        storeId: selectedMerchantStoreId,
        title,
        startAt: startTime,
        deadlineAt,
        pickupStartAt,
        tiers: tiers.map((tier) => ({
          targetCups: Number(tier.cups),
          discountPercent: parseDealFactorToDiscountPercent(tier.dealFactor)
        })),
        notice: notices,
        notifyRadiusKm
      });
      actions.addMerchantGroupBuyActivityFromApi(activity);
      setSubmitMessageKind("success");
      setSubmitMessage("活動已建立。");
    } catch (error) {
      if (error.status) {
        const mappedError = mapGroupBuyActivityCreateError(error, tiers);
        setTierErrors(mappedError.tierErrors);
        setSubmitMessageKind("error");
        setSubmitMessage(mappedError.message);
        return;
      }

      // 網路層失敗（無法連線到後端）時，顯示錯誤並停止。若只建立本機活動，活動永遠不會送到後端，
      // 顧客無法查看或參加，商家卻會收到成功提示。
      setSubmitMessageKind("error");
      setSubmitMessage(`建立失敗，請檢查網路後重試：${error.message}`);
      return;
    } finally {
      setSubmitting(false);
    }

    resetForm();
    goToDashboard();
  }

  return (
    <MobileScreen
      title="建立活動"
      onBack={goToDashboard}
    >
      <Section title="活動資料">
        <MobileInput label="活動名稱" value={title} onChangeText={setTitle} />
        <DateTimeInput
          label="結束時間"
          value={deadlineDate}
          onChange={handleDeadlineChange}
          maximumDate={deadlineLimit}
        />
        <Text style={styles.helperText}>
          開團即開始；結束時間需在建立後 24 小時內，最晚約 {formatDeadlineWithoutYear(deadlineLimit)}。
        </Text>
        <DateTimeInput
          label="取餐開始"
          value={pickupStartDate}
          onChange={setPickupStartDate}
        />
        <Text style={styles.helperText}>
          取餐開始至少需晚於上方「結束時間」（團購截止時間）30 分鐘，預設為截止後 30 分鐘。取餐結束時間固定為取餐開始後 3 小時，由系統自動計算，店家不能自行設定；若店家設有打烊時間，還會確保這 3 小時完全在打烊前。
        </Text>
        <MobileInput label="備註" value={notices} onChangeText={setNotices} />
      </Section>

      <Section title="通知附近顧客">
        <Text style={styles.helperText}>
          建立後立即推播給指定範圍內、最近有回報位置的顧客。
        </Text>
        <NotifyRadiusSelector value={notifyRadiusKm} onChange={setNotifyRadiusKm} />
      </Section>

      <Section title="優惠規則">
        <Text style={styles.helperText}>可設定多個杯數級距，例如 20 杯打 9 折、30 杯打 7 折。</Text>
        {tiers.map((tier, index) => (
          <View key={tier.id} style={styles.tierCard}>
            <View style={styles.tierHeader}>
              <Text style={styles.tierTitle}>優惠級距 {index + 1}</Text>
              {tiers.length > 1 ? (
                <Pressable
                  accessibilityRole="button"
                  onPress={() => removeTier(tier.id)}
                  style={({ pressed }) => [styles.removeButton, pressed && styles.pressed]}
                >
                  <Text style={styles.removeButtonText}>刪除</Text>
                </Pressable>
              ) : null}
            </View>
            <View style={styles.tierInputs}>
              <View style={styles.tierInput}>
                <MobileInput
                  label="杯數門檻"
                  value={tier.cups}
                  onChangeText={(value) => updateTier(tier.id, "cups", value)}
                  keyboardType="number-pad"
                />
              </View>
              <View style={styles.tierInput}>
                <MobileInput
                  label="打幾折"
                  value={tier.dealFactor}
                  onChangeText={(value) => updateTier(tier.id, "dealFactor", value)}
                  keyboardType="decimal-pad"
                  placeholder="例如 7 或 7.9"
                />
              </View>
            </View>
            <Text style={styles.tierSummary}>
              滿 {tier.cups || "0"} 杯打 {tier.dealFactor || "0"} 折
            </Text>
            {tierErrors[tier.id] ? (
              <Text accessibilityRole="alert" style={styles.tierError}>{tierErrors[tier.id]}</Text>
            ) : null}
          </View>
        ))}
        <Pressable
          accessibilityRole="button"
          onPress={addTier}
          style={({ pressed }) => [styles.addTierButton, pressed && styles.pressed]}
        >
          <Text style={styles.addTierButtonText}>新增優惠級距</Text>
        </Pressable>
      </Section>

      <PrimaryButton
        label={submitting ? "建立中..." : "建立活動"}
        onPress={handleCreateGroupBuyActivity}
      />
      {submitMessage ? (
        <Text style={[
          styles.submitMessage,
          submitMessageKind === "error" && styles.errorMessage,
          submitMessageKind === "warning" && styles.warningMessage
        ]}>
          {submitMessage}
        </Text>
      ) : null}
    </MobileScreen>
  );
}

function MobileInput({ label, ...props }) {
  const styles = useThemedStyles(makeStyles);
  const { colors } = useTheme();
  return (
    <View style={styles.inputGroup}>
      <Text style={styles.label}>{label}</Text>
      <TextInput style={styles.input} placeholderTextColor={colors.textSecondary} {...props} />
    </View>
  );
}

function NotifyRadiusSelector({ value, onChange }) {
  const styles = useThemedStyles(makeStyles);
  return (
    <View style={styles.radiusPillRow}>
      {NOTIFY_RADIUS_OPTIONS.map((option) => {
        const selected = option.value === value;
        return (
          <Pressable
            key={option.label}
            accessibilityRole="button"
            accessibilityState={{ selected }}
            onPress={() => onChange(option.value)}
            style={({ pressed }) => [
              styles.radiusPill,
              selected && styles.radiusPillSelected,
              pressed && styles.pressed
            ]}
          >
            <Text style={[styles.radiusPillText, selected && styles.radiusPillTextSelected]}>
              {option.label}
            </Text>
          </Pressable>
        );
      })}
    </View>
  );
}

function DateTimeInput({ label, value, onChange, maximumDate }) {
  const styles = useThemedStyles(makeStyles);
  const [showPicker, setShowPicker] = useState(false);
  const [pickerMode, setPickerMode] = useState("date");

  const handleNativeChange = (event, selectedDate) => {
    if (event.type === "dismissed") {
      setShowPicker(false);
      setPickerMode("date");
      return;
    }

    if (!selectedDate) return;
    onChange(selectedDate);

    if (Platform.OS === "android" && pickerMode === "date") {
      setPickerMode("time");
      setShowPicker(true);
      return;
    }

    setShowPicker(false);
    setPickerMode("date");
  };

  if (Platform.OS === "web") {
    return (
      <View style={styles.inputGroup}>
        <Text style={styles.label}>{label}</Text>
        <View style={styles.webDateRow}>
          <select
            value={toMonthDayKey(value)}
            onChange={(event) => {
              const nextDate = parseMonthDayKey(event.target.value, value);
              if (nextDate) onChange(nextDate);
            }}
            style={styles.webDateSelect}
          >
            {buildDateOptions(maximumDate).map((option) => (
              <option key={option.value} value={option.value}>
                {option.label}
              </option>
            ))}
          </select>
          <input
            type="time"
            value={toWebTimeValue(value)}
            onChange={(event) => {
              const nextDate = parseWebTimeValue(event.target.value, value);
              if (nextDate) onChange(nextDate);
            }}
            style={styles.webTimeInput}
          />
        </View>
      </View>
    );
  }

  return (
    <View style={styles.inputGroup}>
      <Text style={styles.label}>{label}</Text>
      <Pressable
        accessibilityRole="button"
        onPress={() => {
          setPickerMode("date");
          setShowPicker(true);
        }}
        style={({ pressed }) => [styles.datePickerButton, pressed && styles.pressed]}
      >
        <Text style={styles.datePickerText}>{formatDeadlineWithoutYear(value)}</Text>
        <Text style={styles.datePickerHint}>選擇日期時間</Text>
      </Pressable>
      {showPicker && NativeDateTimePicker ? (
        <NativeDateTimePicker
          value={value}
          mode={pickerMode}
          display="default"
          minimumDate={getBusinessNow()}
          maximumDate={maximumDate}
          onChange={handleNativeChange}
        />
      ) : null}
    </View>
  );
}

function buildDateOptions(maximumDate, days = 31) {
  const maximumKey = maximumDate instanceof Date && !Number.isNaN(maximumDate.getTime())
    ? toMonthDayKey(maximumDate)
    : null;

  return Array.from({ length: days }, (_, index) => {
    const date = getBusinessNow();
    date.setDate(date.getDate() + index);
    return {
      value: toMonthDayKey(date),
      label: formatMonthDayLabel(date)
    };
  }).filter((option) => !maximumKey || option.value <= maximumKey);
}

function toMonthDayKey(date) {
  if (!(date instanceof Date) || Number.isNaN(date.getTime())) return "";
  const year = date.getFullYear();
  const month = pad(date.getMonth() + 1);
  const day = pad(date.getDate());
  return `${year}-${month}-${day}`;
}

function parseMonthDayKey(value, currentDate) {
  if (!value) return null;
  const [year, month, day] = value.split("-").map(Number);
  const nextDate = new Date(currentDate);
  nextDate.setFullYear(year, month - 1, day);
  return Number.isNaN(nextDate.getTime()) ? null : nextDate;
}

function toWebTimeValue(date) {
  if (!(date instanceof Date) || Number.isNaN(date.getTime())) return "";
  return `${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

function parseWebTimeValue(value, currentDate) {
  if (!value) return null;
  const [hours, minutes] = value.split(":").map(Number);
  const nextDate = new Date(currentDate);
  nextDate.setHours(hours, minutes, 0, 0);
  return Number.isNaN(nextDate.getTime()) ? null : nextDate;
}

function formatDeadlineWithoutYear(date) {
  if (!(date instanceof Date) || Number.isNaN(date.getTime())) return "";
  return `${pad(date.getMonth() + 1)}/${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

function formatMonthDayLabel(date) {
  const weekday = ["日", "一", "二", "三", "四", "五", "六"][date.getDay()];
  return `${pad(date.getMonth() + 1)}/${pad(date.getDate())}（${weekday}）`;
}

function pad(value) {
  return String(value).padStart(2, "0");
}

function getDeadlineLimit(referenceDate = getBusinessNow()) {
  return new Date(referenceDate.getTime() + MAX_ACTIVITY_DEADLINE_MS);
}

function getDefaultPickupStartDate(deadlineDate) {
  const baseTime = deadlineDate instanceof Date && !Number.isNaN(deadlineDate.getTime())
    ? deadlineDate.getTime()
    : getBusinessNow().getTime();
  return new Date(baseTime + DEFAULT_PICKUP_AFTER_DEADLINE_MS);
}

function getDeadlineValidationError(startDate, deadlineDate) {
  if (!(deadlineDate instanceof Date) || Number.isNaN(deadlineDate.getTime())) {
    return "請選擇有效的結束時間。";
  }

  const diff = deadlineDate.getTime() - startDate.getTime();
  if (diff <= 0) {
    return "結束時間必須晚於目前時間。";
  }
  if (diff > MAX_ACTIVITY_DEADLINE_MS) {
    return "結束時間必須在建立後 24 小時內。";
  }

  return "";
}

function getPickupValidationError(deadlineDate, pickupStartDate) {
  if (!(pickupStartDate instanceof Date) || Number.isNaN(pickupStartDate.getTime())) {
    return "請選擇有效的取餐開始時間。";
  }
  if (pickupStartDate.getTime() - deadlineDate.getTime() < MIN_PICKUP_AFTER_DEADLINE_MS) {
    return "取餐開始時間至少要晚於團購截止時間 30 分鐘。";
  }
  return "";
}

const makeStyles = (colors, tones) => StyleSheet.create({
  helperText: {
    color: colors.textSecondary,
    fontSize: 12,
    lineHeight: 18
  },
  tierCard: {
    gap: 10,
    borderRadius: 14,
    borderWidth: 1,
    borderColor: colors.lineDecor,
    backgroundColor: colors.recess,
    padding: 12
  },
  tierHeader: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 10
  },
  tierTitle: {
    color: colors.text,
    fontSize: 14,
    fontWeight: "900"
  },
  tierInputs: {
    flexDirection: "row",
    gap: 10
  },
  tierInput: {
    flex: 1
  },
  tierSummary: {
    color: colors.accentInk,
    fontSize: 12,
    fontWeight: "800"
  },
  tierError: {
    color: tones.danger.fg,
    fontSize: 12,
    fontWeight: "800",
    lineHeight: 18
  },
  addTierButton: {
    minHeight: 44,
    borderRadius: 13,
    borderWidth: 1,
    borderColor: colors.accent,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: colors.recess
  },
  addTierButtonText: {
    color: colors.accentInk,
    fontSize: 13,
    fontWeight: "900"
  },
  removeButton: {
    minHeight: 32,
    borderRadius: 999,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: tones.danger.bg,
    paddingHorizontal: 12
  },
  removeButtonText: {
    color: tones.danger.fg,
    fontSize: 12,
    fontWeight: "900"
  },
  pressed: {
    opacity: 0.72
  },
  radiusPillRow: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 10
  },
  radiusPill: {
    minHeight: 40,
    borderRadius: 999,
    borderWidth: 1,
    borderColor: colors.lineInput,
    backgroundColor: colors.page,
    alignItems: "center",
    justifyContent: "center",
    paddingHorizontal: 16
  },
  radiusPillSelected: {
    borderColor: colors.accent,
    backgroundColor: colors.recess
  },
  radiusPillText: {
    color: colors.textSecondary,
    fontSize: 13,
    fontWeight: "800"
  },
  radiusPillTextSelected: {
    color: colors.accentInk
  },
  inputGroup: {
    gap: 6
  },
  label: {
    color: colors.textSecondary,
    fontSize: 13,
    fontWeight: "800"
  },
  input: {
    minHeight: 52,
    borderRadius: 16,
    borderWidth: 1,
    borderColor: colors.lineInput,
    backgroundColor: colors.page,
    color: colors.text,
    fontSize: 16,
    paddingHorizontal: 14
  },
  datePickerButton: {
    minHeight: 56,
    borderRadius: 16,
    borderWidth: 1,
    borderColor: colors.lineInput,
    backgroundColor: colors.page,
    justifyContent: "center",
    paddingHorizontal: 14,
    paddingVertical: 9
  },
  datePickerText: {
    color: colors.text,
    fontSize: 16,
    fontWeight: "700"
  },
  datePickerHint: {
    color: colors.accentInk,
    fontSize: 12,
    fontWeight: "800",
    marginTop: 4
  },
  webDateRow: {
    flexDirection: "row",
    gap: 10
  },
  webDateSelect: {
    flex: 1,
    minHeight: 52,
    borderRadius: 16,
    borderWidth: 1,
    borderStyle: "solid",
    borderColor: colors.lineInput,
    backgroundColor: colors.page,
    color: colors.text,
    fontSize: 16,
    paddingLeft: 14,
    paddingRight: 14
  },
  webTimeInput: {
    width: 132,
    minHeight: 52,
    borderRadius: 16,
    borderWidth: 1,
    borderStyle: "solid",
    borderColor: colors.lineInput,
    backgroundColor: colors.page,
    color: colors.text,
    fontSize: 16,
    paddingLeft: 14,
    paddingRight: 14
  },
  submitMessage: {
    color: tones.success.fg,
    fontSize: 14,
    fontWeight: "800",
    textAlign: "center"
  },
  errorMessage: {
    color: tones.danger.fg
  },
  warningMessage: {
    color: tones.warning.fg
  }
});
