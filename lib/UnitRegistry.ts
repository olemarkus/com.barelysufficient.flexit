/* eslint-disable max-lines */
import { getBacnetClient, BacnetEnums, setBacnetLogger } from './bacnetClient';
import { discoverFlexitUnits } from './flexitDiscovery';
import { FanProfileError } from './FanProfileError';
import {
  FlexitCloudClient,
  bacnetObjectToCloudPath,
  cloudPathToBacnetObject,
  AuthenticationError,
  HttpError,
} from './flexitCloudClient';
import { createRuntimeLogger, RuntimeLogger, LogFields } from './logging';

// Helper to clamp values
function clamp(n: number, min: number, max: number) {
  return Math.max(min, Math.min(max, n));
}

function normalizeBacnetPort(value: unknown): number | undefined {
  const numeric = Number(value);
  if (!Number.isInteger(numeric)) return undefined;
  if (numeric < 1 || numeric > 65535) return undefined;
  return numeric;
}

export interface FlexitDevice {
    getData(): { unitId: string };
    getSetting(key: string): string | number | boolean | null;
    applyRegistrySettings?(settings: Record<string, any>): Promise<void>;
    setSetting?(settings: Record<string, any>): Promise<void>;
    setSettings?(settings: Record<string, any>): Promise<void>;
    setCapabilityValue(cap: string, value: any): Promise<void>;
    setAvailable(): Promise<void>;
    setUnavailable(reason?: string): Promise<void>;
    log(...args: any[]): void;
    error(...args: any[]): void;
}

const PRESENT_VALUE_ID = 85;
const OBJECT_TYPE = BacnetEnums.ObjectType;
const DEFAULT_FIREPLACE_VENTILATION_MINUTES = 10;
const DEFAULT_WRITE_PRIORITY = 13;
const FLEXIT_GO_WRITE_PRIORITY = 16;
const FAN_PROFILE_RANGE_MIN_PROPERTY = 5036;
const FAN_PROFILE_RANGE_MAX_PROPERTY = 5037;
export const MIN_TARGET_TEMPERATURE_C = 10;
export const MAX_TARGET_TEMPERATURE_C = 30;
const TARGET_TEMPERATURE_STEP_C = 0.5;
export const TARGET_TEMPERATURE_HOME_SETTING = 'target_temperature_home';
export const TARGET_TEMPERATURE_AWAY_SETTING = 'target_temperature_away';
export const FREE_COOLING_ENABLED_SETTING = 'free_cooling_enabled';
export const FREE_COOLING_TEMPERATURE_SETPOINT_SETTING = 'free_cooling_extract_temp_setpoint';
export const FREE_COOLING_OUTSIDE_TEMPERATURE_LIMIT_SETTING = 'free_cooling_outside_temp_limit';
export const FREE_COOLING_MIN_ON_TIME_SECONDS_SETTING = 'free_cooling_min_on_time_seconds';
export const FIREPLACE_DURATION_SETTING = 'fireplace_duration_minutes';
export const HIGH_DURATION_SETTING = 'high_duration_minutes';
const BACNET_IP_SETTING = 'ip';
const BACNET_PORT_SETTING = 'bacnetPort';
export const MIN_FIREPLACE_DURATION_MINUTES = 1;
export const MAX_FIREPLACE_DURATION_MINUTES = 360;
export const MIN_HIGH_DURATION_MINUTES = 0;
export const MAX_HIGH_DURATION_MINUTES = 360;
export const MIN_FREE_COOLING_TEMPERATURE_C = 10;
export const MAX_FREE_COOLING_TEMPERATURE_C = 30;
const FREE_COOLING_TEMPERATURE_STEP_C = 0.5;
export const MIN_FREE_COOLING_MIN_ON_TIME_SECONDS = 0;
export const MAX_FREE_COOLING_MIN_ON_TIME_SECONDS = 18_000;
export const FREE_COOLING_DT_START_SETTING = 'free_cooling_dt_start_k';
export const FREE_COOLING_DT_STOP_SETTING = 'free_cooling_dt_stop_k';
export const MIN_FREE_COOLING_DT_K = 0;
export const MAX_FREE_COOLING_DT_K = 10;
const FREE_COOLING_DT_STEP_K = 0.5;
export const DEICING_ENABLED_SETTING = 'deicing_enabled';
export const DEICING_ROTOR_SPEED_SETTING = 'deicing_rotor_speed_percent';
export const DEICING_SUPPLY_FAN_SETTING = 'deicing_supply_fan_percent';
export const DEICING_EXHAUST_FAN_SETTING = 'deicing_exhaust_fan_percent';
export const MIN_DEICING_PERCENT = 0;
export const MAX_DEICING_PERCENT = 100;
type TargetTemperatureMode = 'home' | 'away';
export const FILTER_CHANGE_INTERVAL_MONTHS_SETTING = 'filter_change_interval_months';
export const FILTER_CHANGE_INTERVAL_HOURS_LEGACY_SETTING = 'filter_change_interval_hours';
export const FAN_PROFILE_MODES = ['home', 'away', 'high', 'fireplace', 'cooker'] as const;
export type FanProfileMode = (typeof FAN_PROFILE_MODES)[number];
export type FanProfileFan = 'supply' | 'exhaust';
export interface FanProfileUpdate {
  mode: FanProfileMode;
  supply: number;
  exhaust: number;
}
// Sequence linked profiles without imposing additional value restrictions.
const FAN_PROFILE_SAVE_ORDER: readonly FanProfileMode[] = ['away', 'home', 'high', 'fireplace', 'cooker'];
const CURRENT_FAN_SETPOINT_CAPABILITIES: Record<FanProfileFan, string> = {
  supply: 'measure_fan_setpoint_percent',
  exhaust: 'measure_fan_setpoint_percent.extract',
};
// Homey settings use static bounds. Configuration-specific Flexit GO range hints
// must not become universal limits for every unit or mode.
export const MIN_FAN_PROFILE_PERCENT = 30;
export const MAX_FAN_PROFILE_PERCENT = 100;
export const FAN_PROFILE_SETTING_KEYS: Record<FanProfileMode, Record<FanProfileFan, string>> = {
  home: {
    supply: 'fan_profile_home_supply',
    exhaust: 'fan_profile_home_exhaust',
  },
  away: {
    supply: 'fan_profile_away_supply',
    exhaust: 'fan_profile_away_exhaust',
  },
  high: {
    supply: 'fan_profile_high_supply',
    exhaust: 'fan_profile_high_exhaust',
  },
  fireplace: {
    supply: 'fan_profile_fireplace_supply',
    exhaust: 'fan_profile_fireplace_exhaust',
  },
  cooker: {
    supply: 'fan_profile_cooker_supply',
    exhaust: 'fan_profile_cooker_exhaust',
  },
};
const FAN_PROFILE_OBJECTS: Record<FanProfileMode, Record<FanProfileFan, { type: number; instance: number }>> = {
  high: {
    supply: { type: OBJECT_TYPE.ANALOG_VALUE, instance: 1835 },
    exhaust: { type: OBJECT_TYPE.ANALOG_VALUE, instance: 1840 },
  },
  home: {
    supply: { type: OBJECT_TYPE.ANALOG_VALUE, instance: 1836 },
    exhaust: { type: OBJECT_TYPE.ANALOG_VALUE, instance: 1841 },
  },
  away: {
    supply: { type: OBJECT_TYPE.ANALOG_VALUE, instance: 1837 },
    exhaust: { type: OBJECT_TYPE.ANALOG_VALUE, instance: 1842 },
  },
  fireplace: {
    supply: { type: OBJECT_TYPE.ANALOG_VALUE, instance: 1838 },
    exhaust: { type: OBJECT_TYPE.ANALOG_VALUE, instance: 1843 },
  },
  cooker: {
    supply: { type: OBJECT_TYPE.ANALOG_VALUE, instance: 1839 },
    exhaust: { type: OBJECT_TYPE.ANALOG_VALUE, instance: 1844 },
  },
};
const FAN_PROFILE_DATA_KEYS: Record<FanProfileMode, Record<FanProfileFan, string>> = {
  home: {
    supply: 'fan_profile.home.supply',
    exhaust: 'fan_profile.home.exhaust',
  },
  away: {
    supply: 'fan_profile.away.supply',
    exhaust: 'fan_profile.away.exhaust',
  },
  high: {
    supply: 'fan_profile.high.supply',
    exhaust: 'fan_profile.high.exhaust',
  },
  fireplace: {
    supply: 'fan_profile.fireplace.supply',
    exhaust: 'fan_profile.fireplace.exhaust',
  },
  cooker: {
    supply: 'fan_profile.cooker.supply',
    exhaust: 'fan_profile.cooker.exhaust',
  },
};
// Flexit GO observed behavior: 5 months is written as 3660 hours (5 * 732).
export const FILTER_CHANGE_INTERVAL_HOURS_PER_MONTH = 732;
export const MIN_FILTER_CHANGE_INTERVAL_MONTHS = 3;
export const MAX_FILTER_CHANGE_INTERVAL_MONTHS = 12;
export const MIN_FILTER_CHANGE_INTERVAL_HOURS = (
  MIN_FILTER_CHANGE_INTERVAL_MONTHS * FILTER_CHANGE_INTERVAL_HOURS_PER_MONTH
);
export const MAX_FILTER_CHANGE_INTERVAL_HOURS = (
  MAX_FILTER_CHANGE_INTERVAL_MONTHS * FILTER_CHANGE_INTERVAL_HOURS_PER_MONTH
);

const POLL_INTERVAL_MS = 10_000;
const CLOUD_POLL_INTERVAL_MS = 60_000;
const CLOUD_MAX_READ_DATAPOINTS_PER_REQUEST = 24;
const MODE_MISMATCH_GRACE_MS = 1000;
const REDISCOVERY_INTERVAL_MS = 60_000;
const MAX_BACNET_CONSECUTIVE_FAILURES = 3;
const MAX_CLOUD_CONSECUTIVE_FAILURES = 3;
const DEFAULT_WRITE_TIMEOUT_MS = 5_000;
const CLOUD_VERIFY_RETRY_DELAY_MS = 750;
const CLOUD_VERIFY_MAX_ATTEMPTS = 3;
const FIREPLACE_TRIGGER_RECHECK_INTERVAL_MS = 750;
const FIREPLACE_TRIGGER_RECHECKS = 3;
const EXTRACT_AIR_TEMPERATURE_PRIMARY_INSTANCE = 59;
const EXTRACT_AIR_TEMPERATURE_ALT_INSTANCE = 95;

const VENTILATION_MODE_VALUES = {
  STOP: 1,
  AWAY: 2,
  HOME: 3,
  HIGH: 4,
};

const OPERATION_MODE_VALUES = {
  OFF: 1,
  AWAY: 2,
  HOME: 3,
  HIGH: 4,
  COOKER_HOOD: 5,
  FIREPLACE: 6,
  TEMPORARY_HIGH: 7,
};

const TRIGGER_VALUE = 2;
const FIREPLACE_TRIGGER_IDLE = 1;
const STOP_WRITE_TAG = 'stop';
const HEATING_COIL_OFF = 0;
const HEATING_COIL_ON = 1;
const COOKER_HOOD_ON = 1;
const FREE_COOLING_ACTIVE_MODE_VALUE = 10;

const BACNET_OBJECTS = {
  heatExchangerSpeed: { type: OBJECT_TYPE.ANALOG_OUTPUT, instance: 0 },
  comfortButton: { type: OBJECT_TYPE.BINARY_VALUE, instance: 50 },
  comfortButtonDelay: { type: OBJECT_TYPE.POSITIVE_INTEGER_VALUE, instance: 318 },
  ventilationMode: { type: OBJECT_TYPE.MULTI_STATE_VALUE, instance: 42 },
  operationMode: { type: OBJECT_TYPE.MULTI_STATE_VALUE, instance: 361 },
  actualVentilationMode: { type: OBJECT_TYPE.MULTI_STATE_VALUE, instance: 19 },
  heatingCoilEnable: { type: OBJECT_TYPE.BINARY_VALUE, instance: 445 },
  dehumidificationSlopeRequest: { type: OBJECT_TYPE.BINARY_VALUE, instance: 653 },
  dehumidificationFanControl: { type: OBJECT_TYPE.ANALOG_VALUE, instance: 1870 },
  freeCoolingEnabled: { type: OBJECT_TYPE.BINARY_VALUE, instance: 478 },
  freeCoolingOutsideTemperatureLimit: { type: OBJECT_TYPE.ANALOG_VALUE, instance: 1934 },
  freeCoolingTemperatureSetpoint: { type: OBJECT_TYPE.ANALOG_VALUE, instance: 2071 },
  freeCoolingMinOnTime: { type: OBJECT_TYPE.POSITIVE_INTEGER_VALUE, instance: 296 },
  freeCoolingDtStart: { type: OBJECT_TYPE.ANALOG_VALUE, instance: 1936 },
  freeCoolingDtStop: { type: OBJECT_TYPE.ANALOG_VALUE, instance: 1937 },
  deicingRotorActive: { type: OBJECT_TYPE.BINARY_VALUE, instance: 404 },
  deicingFanActive: { type: OBJECT_TYPE.BINARY_VALUE, instance: 405 },
  deicingEnabled: { type: OBJECT_TYPE.BINARY_VALUE, instance: 406 },
  deicingRotorSpeed: { type: OBJECT_TYPE.ANALOG_VALUE, instance: 1852 },
  deicingSupplyFanSpeed: { type: OBJECT_TYPE.ANALOG_VALUE, instance: 1878 },
  deicingExhaustFanSpeed: { type: OBJECT_TYPE.ANALOG_VALUE, instance: 1958 },
  deicingRotorStartTemperature: { type: OBJECT_TYPE.ANALOG_VALUE, instance: 1939 },
  deicingFanStartTemperature: { type: OBJECT_TYPE.ANALOG_VALUE, instance: 1938 },
  deicingActivationTime: { type: OBJECT_TYPE.POSITIVE_INTEGER_VALUE, instance: 272 },
  deicingMaxOffTime: { type: OBJECT_TYPE.POSITIVE_INTEGER_VALUE, instance: 298 },
  deicingMinOffTime: { type: OBJECT_TYPE.POSITIVE_INTEGER_VALUE, instance: 299 },
  deicingOffTimeRampStartTemperature: { type: OBJECT_TYPE.ANALOG_VALUE, instance: 1942 },
  deicingOffTimeRampEndTemperature: { type: OBJECT_TYPE.ANALOG_VALUE, instance: 1943 },
  rapidVentilationTrigger: { type: OBJECT_TYPE.MULTI_STATE_VALUE, instance: 357 },
  rapidVentilationRuntime: { type: OBJECT_TYPE.POSITIVE_INTEGER_VALUE, instance: 293 },
  rapidVentilationRemaining: { type: OBJECT_TYPE.ANALOG_VALUE, instance: 2031 },
  rapidVentilationState: { type: OBJECT_TYPE.BINARY_VALUE, instance: 15 },
  fireplaceVentilationTrigger: { type: OBJECT_TYPE.MULTI_STATE_VALUE, instance: 360 },
  fireplaceVentilationRuntime: { type: OBJECT_TYPE.POSITIVE_INTEGER_VALUE, instance: 270 },
  fireplaceVentilationRemaining: { type: OBJECT_TYPE.ANALOG_VALUE, instance: 2038 },
  filterOperatingTime: { type: OBJECT_TYPE.ANALOG_VALUE, instance: 285 },
  fireplaceState: { type: OBJECT_TYPE.BINARY_VALUE, instance: 400 },
  cookerHood: { type: OBJECT_TYPE.BINARY_VALUE, instance: 402 },
  resetTempVentOp: { type: OBJECT_TYPE.BINARY_VALUE, instance: 452 },
  resetTempRapidRf: { type: OBJECT_TYPE.BINARY_VALUE, instance: 487 },
  resetTempFireplaceRf: { type: OBJECT_TYPE.BINARY_VALUE, instance: 488 },
};
const FILTER_LIMIT_OBJECT = { type: OBJECT_TYPE.ANALOG_VALUE, instance: 286 };
const TARGET_TEMPERATURE_OBJECTS: Record<TargetTemperatureMode, { type: number; instance: number }> = {
  home: { type: OBJECT_TYPE.ANALOG_VALUE, instance: 1994 },
  away: { type: OBJECT_TYPE.ANALOG_VALUE, instance: 1985 },
};
const TARGET_TEMPERATURE_DATA_KEYS: Record<TargetTemperatureMode, string> = {
  home: 'target_temperature.home',
  away: 'target_temperature.away',
};
const TARGET_TEMPERATURE_SETTING_KEYS: Record<TargetTemperatureMode, string> = {
  home: TARGET_TEMPERATURE_HOME_SETTING,
  away: TARGET_TEMPERATURE_AWAY_SETTING,
};
const FIREPLACE_DURATION_DATA_KEY = 'fireplace_duration_minutes';
const HIGH_DURATION_DATA_KEY = 'high_duration_minutes';

const objectKey = (type: number, instance: number) => `${type}:${instance}`;
const objectIdKey = (objectId: { type: number; instance: number }) => objectKey(objectId.type, objectId.instance);
const FIREPLACE_RUNTIME_KEY = objectKey(
  BACNET_OBJECTS.fireplaceVentilationRuntime.type,
  BACNET_OBJECTS.fireplaceVentilationRuntime.instance,
);
const VENTILATION_MODE_KEY = objectKey(
  BACNET_OBJECTS.ventilationMode.type,
  BACNET_OBJECTS.ventilationMode.instance,
);
const OPERATION_MODE_KEY = objectKey(
  BACNET_OBJECTS.operationMode.type,
  BACNET_OBJECTS.operationMode.instance,
);
const COMFORT_BUTTON_KEY = objectKey(
  BACNET_OBJECTS.comfortButton.type,
  BACNET_OBJECTS.comfortButton.instance,
);
const HEATING_COIL_ENABLE_KEY = objectKey(
  BACNET_OBJECTS.heatingCoilEnable.type,
  BACNET_OBJECTS.heatingCoilEnable.instance,
);
const RAPID_ACTIVE_KEY = objectKey(
  BACNET_OBJECTS.rapidVentilationState.type,
  BACNET_OBJECTS.rapidVentilationState.instance,
);
const FIREPLACE_ACTIVE_KEY = objectKey(
  BACNET_OBJECTS.fireplaceState.type,
  BACNET_OBJECTS.fireplaceState.instance,
);
const FIREPLACE_TRIGGER_KEY = objectKey(
  BACNET_OBJECTS.fireplaceVentilationTrigger.type,
  BACNET_OBJECTS.fireplaceVentilationTrigger.instance,
);
const TEMPORARY_VENTILATION_POINTS = [
  BACNET_OBJECTS.fireplaceVentilationTrigger,
  BACNET_OBJECTS.fireplaceState,
  BACNET_OBJECTS.operationMode,
  BACNET_OBJECTS.rapidVentilationState,
];
const COOKER_HOOD_KEY = objectKey(
  BACNET_OBJECTS.cookerHood.type,
  BACNET_OBJECTS.cookerHood.instance,
);
const TEMP_VENT_REMAINING_KEY = objectKey(OBJECT_TYPE.ANALOG_VALUE, 2005);
const RAPID_REMAINING_KEY = objectKey(OBJECT_TYPE.ANALOG_VALUE, 2031);
const FIREPLACE_REMAINING_KEY = objectKey(OBJECT_TYPE.ANALOG_VALUE, 2038);
const MODE_RF_INPUT_KEY = objectKey(OBJECT_TYPE.ANALOG_VALUE, 2125);
const SUPPLY_TEMPERATURE_KEY = objectKey(OBJECT_TYPE.ANALOG_INPUT, 4);
const OUTDOOR_TEMPERATURE_KEY = objectKey(OBJECT_TYPE.ANALOG_INPUT, 1);
const EXHAUST_TEMPERATURE_KEY = objectKey(OBJECT_TYPE.ANALOG_INPUT, 11);
const EXTRACT_TEMPERATURE_PRIMARY_KEY = objectKey(
  OBJECT_TYPE.ANALOG_INPUT,
  EXTRACT_AIR_TEMPERATURE_PRIMARY_INSTANCE,
);
const EXTRACT_TEMPERATURE_ALT_KEY = objectKey(
  OBJECT_TYPE.ANALOG_INPUT,
  EXTRACT_AIR_TEMPERATURE_ALT_INSTANCE,
);
const EXTRACT_HUMIDITY_KEY = objectKey(OBJECT_TYPE.ANALOG_INPUT, 96);
const HEATING_COIL_POWER_KEY = objectKey(OBJECT_TYPE.ANALOG_VALUE, 194);
const SUPPLY_FAN_SPEED_PERCENT_KEY = objectKey(OBJECT_TYPE.ANALOG_OUTPUT, 3);
const EXTRACT_FAN_SPEED_PERCENT_KEY = objectKey(OBJECT_TYPE.ANALOG_OUTPUT, 4);
const DEHUMIDIFICATION_FAN_CONTROL_KEY = objectKey(
  BACNET_OBJECTS.dehumidificationFanControl.type,
  BACNET_OBJECTS.dehumidificationFanControl.instance,
);
const DEHUMIDIFICATION_SLOPE_REQUEST_KEY = objectKey(
  BACNET_OBJECTS.dehumidificationSlopeRequest.type,
  BACNET_OBJECTS.dehumidificationSlopeRequest.instance,
);
const FREE_COOLING_ENABLED_KEY = objectKey(
  BACNET_OBJECTS.freeCoolingEnabled.type,
  BACNET_OBJECTS.freeCoolingEnabled.instance,
);
const FREE_COOLING_OUTSIDE_TEMPERATURE_LIMIT_KEY = objectKey(
  BACNET_OBJECTS.freeCoolingOutsideTemperatureLimit.type,
  BACNET_OBJECTS.freeCoolingOutsideTemperatureLimit.instance,
);
const FREE_COOLING_TEMPERATURE_SETPOINT_KEY = objectKey(
  BACNET_OBJECTS.freeCoolingTemperatureSetpoint.type,
  BACNET_OBJECTS.freeCoolingTemperatureSetpoint.instance,
);
const FREE_COOLING_MIN_ON_TIME_KEY = objectKey(
  BACNET_OBJECTS.freeCoolingMinOnTime.type,
  BACNET_OBJECTS.freeCoolingMinOnTime.instance,
);
const DEICING_ENABLED_KEY = objectIdKey(BACNET_OBJECTS.deicingEnabled);
const DEICING_ROTOR_ACTIVE_KEY = objectIdKey(BACNET_OBJECTS.deicingRotorActive);
const DEICING_FAN_ACTIVE_KEY = objectIdKey(BACNET_OBJECTS.deicingFanActive);
const ACTUAL_VENTILATION_MODE_KEY = objectKey(
  BACNET_OBJECTS.actualVentilationMode.type,
  BACNET_OBJECTS.actualVentilationMode.instance,
);
const FILTER_TIME_KEY = objectKey(OBJECT_TYPE.ANALOG_VALUE, 285);
const FILTER_LIMIT_KEY = objectKey(OBJECT_TYPE.ANALOG_VALUE, 286);
const TARGET_TEMPERATURE_MODE_PROBE_KEY_MAP: ReadonlyArray<readonly [string, string]> = [
  [OPERATION_MODE_KEY, 'operation_mode'],
  [VENTILATION_MODE_KEY, 'ventilation_mode'],
  [COMFORT_BUTTON_KEY, 'comfort_button'],
  [RAPID_ACTIVE_KEY, 'rapid_active'],
  [FIREPLACE_ACTIVE_KEY, 'fireplace_active'],
  [TEMP_VENT_REMAINING_KEY, 'remaining_temp_vent_op'],
  [RAPID_REMAINING_KEY, 'remaining_rapid_vent'],
  [FIREPLACE_REMAINING_KEY, 'remaining_fireplace_vent'],
  [MODE_RF_INPUT_KEY, 'mode_rf_input'],
] as const;
const MODE_SIGNAL_KEYS = [
  'comfort_button',
  'ventilation_mode',
  'operation_mode',
  'rapid_active',
  'fireplace_active',
  'remaining_rapid_vent',
  'remaining_fireplace_vent',
  'remaining_temp_vent_op',
  'mode_rf_input',
];
const CAPABILITY_MAPPINGS = [
  { dataKey: 'measure_temperature', capability: 'measure_temperature' },
  { dataKey: 'measure_temperature.outdoor', capability: 'measure_temperature.outdoor' },
  // Supply air again as its own sensor tile; the thermostat view alone shows measure_temperature.
  { dataKey: 'measure_temperature', capability: 'measure_temperature.supply' },
  { dataKey: 'measure_temperature.exhaust', capability: 'measure_temperature.exhaust' },
  { dataKey: 'measure_temperature.extract', capability: 'measure_temperature.extract' },
  { dataKey: 'measure_heat_exchanger_speed_percent', capability: 'measure_heat_exchanger_speed_percent' },
  { dataKey: 'measure_power', capability: 'measure_power' },
  { dataKey: 'measure_humidity', capability: 'measure_humidity' },
  { dataKey: 'measure_motor_rpm', capability: 'measure_motor_rpm' },
  { dataKey: 'measure_motor_rpm.extract', capability: 'measure_motor_rpm.extract' },
  { dataKey: 'measure_fan_speed_percent', capability: 'measure_fan_speed_percent' },
  { dataKey: 'measure_fan_speed_percent.extract', capability: 'measure_fan_speed_percent.extract' },
] as const;
const DEHUMIDIFICATION_ACTIVE_CAPABILITY = 'dehumidification_active';
const FREE_COOLING_ACTIVE_CAPABILITY = 'free_cooling_active';
const VENTILATION_STOPPED_CAPABILITY = 'ventilation_stopped';
const DEICING_ACTIVE_CAPABILITY = 'deicing_active';
const FREE_COOLING_WRITE_GROUP = 'free_cooling';
const DEICING_WRITE_GROUP = 'deicing';

/** A writable analog value that is mirrored by a device setting of the same key. */
interface AnalogSettingPoint {
  objectId: { type: number; instance: number };
  settingKey: string;
  normalize: (value: unknown) => number;
  label: string;
  writeGroup: string;
}

/** A value only the unit can change, shown as a formatted read-only label setting. */
interface ReadOnlyLabelPoint {
  objectId: { type: number; instance: number };
  settingKey: string;
  format: (value: number) => string | undefined;
}

const FREE_COOLING_DT_POINTS: Record<'start' | 'stop', AnalogSettingPoint> = {
  start: {
    objectId: BACNET_OBJECTS.freeCoolingDtStart,
    settingKey: FREE_COOLING_DT_START_SETTING,
    normalize: normalizeFreeCoolingDt,
    label: 'free cooling dT start',
    writeGroup: FREE_COOLING_WRITE_GROUP,
  },
  stop: {
    objectId: BACNET_OBJECTS.freeCoolingDtStop,
    settingKey: FREE_COOLING_DT_STOP_SETTING,
    normalize: normalizeFreeCoolingDt,
    label: 'free cooling dT stop',
    writeGroup: FREE_COOLING_WRITE_GROUP,
  },
};
const DEICING_PERCENT_POINTS: Record<'rotorSpeed' | 'supplyFan' | 'exhaustFan', AnalogSettingPoint> = {
  rotorSpeed: {
    objectId: BACNET_OBJECTS.deicingRotorSpeed,
    settingKey: DEICING_ROTOR_SPEED_SETTING,
    normalize: normalizeDeicingPercent,
    label: 'de-icing rotor speed',
    writeGroup: DEICING_WRITE_GROUP,
  },
  supplyFan: {
    objectId: BACNET_OBJECTS.deicingSupplyFanSpeed,
    settingKey: DEICING_SUPPLY_FAN_SETTING,
    normalize: normalizeDeicingPercent,
    label: 'de-icing supply fan speed',
    writeGroup: DEICING_WRITE_GROUP,
  },
  exhaustFan: {
    objectId: BACNET_OBJECTS.deicingExhaustFanSpeed,
    settingKey: DEICING_EXHAUST_FAN_SETTING,
    normalize: normalizeDeicingPercent,
    label: 'de-icing exhaust fan speed',
    writeGroup: DEICING_WRITE_GROUP,
  },
};
// Matches what Flexit GO exposes: these are configured on the unit and only displayed here.
const READ_ONLY_LABEL_POINTS: ReadonlyArray<ReadOnlyLabelPoint> = [
  {
    objectId: BACNET_OBJECTS.deicingRotorStartTemperature,
    settingKey: 'deicing_rotor_start_temperature',
    format: formatTemperatureLabel,
  },
  {
    objectId: BACNET_OBJECTS.deicingFanStartTemperature,
    settingKey: 'deicing_fan_start_temperature',
    format: formatTemperatureLabel,
  },
  {
    objectId: BACNET_OBJECTS.deicingActivationTime,
    settingKey: 'deicing_active_time',
    format: formatSecondsLabel,
  },
  {
    objectId: BACNET_OBJECTS.deicingMaxOffTime,
    settingKey: 'deicing_max_off_time',
    format: formatSecondsLabel,
  },
  {
    objectId: BACNET_OBJECTS.deicingOffTimeRampStartTemperature,
    settingKey: 'deicing_off_time_ramp_start_temperature',
    format: formatTemperatureLabel,
  },
  {
    objectId: BACNET_OBJECTS.deicingMinOffTime,
    settingKey: 'deicing_min_off_time',
    format: formatSecondsLabel,
  },
  {
    objectId: BACNET_OBJECTS.deicingOffTimeRampEndTemperature,
    settingKey: 'deicing_off_time_ramp_end_temperature',
    format: formatTemperatureLabel,
  },
];
// Polled under their setting key, so the settings sync can read them straight from poll data.
const POLLED_SETTING_POINTS = [
  ...Object.values(FREE_COOLING_DT_POINTS),
  ...Object.values(DEICING_PERCENT_POINTS),
  ...READ_ONLY_LABEL_POINTS,
];

const MODE_RF_INPUT_MAP: Record<number, 'home' | 'away' | 'high' | 'fireplace'> = {
  3: 'high',
  13: 'high',
  24: 'home',
  26: 'fireplace',
};
const FAN_MODE_LABELS: Record<FanProfileMode, string> = {
  home: 'Home',
  away: 'Away',
  high: 'High',
  fireplace: 'Fireplace',
  cooker: 'Cooker hood',
};

const NEVER_BLOCK_KEYS = new Set<string>([
  objectKey(BACNET_OBJECTS.ventilationMode.type, BACNET_OBJECTS.ventilationMode.instance),
  objectKey(OBJECT_TYPE.BINARY_VALUE, 50),
  objectKey(OBJECT_TYPE.MULTI_STATE_VALUE, 360),
  objectKey(OBJECT_TYPE.POSITIVE_INTEGER_VALUE, 270),
  objectKey(OBJECT_TYPE.MULTI_STATE_VALUE, 357),
  objectKey(BACNET_OBJECTS.filterOperatingTime.type, BACNET_OBJECTS.filterOperatingTime.instance),
]);

function mapOperationMode(value: number): 'home' | 'away' | 'high' | 'fireplace' | 'cooker' {
  switch (value) {
    case OPERATION_MODE_VALUES.HOME:
      return 'home';
    case OPERATION_MODE_VALUES.AWAY:
      return 'away';
    case OPERATION_MODE_VALUES.HIGH:
    case OPERATION_MODE_VALUES.TEMPORARY_HIGH:
      return 'high';
    case OPERATION_MODE_VALUES.FIREPLACE:
      return 'fireplace';
    case OPERATION_MODE_VALUES.COOKER_HOOD:
      return 'cooker';
    case OPERATION_MODE_VALUES.OFF:
    default:
      return 'away';
  }
}

function mapVentilationMode(value: number): 'home' | 'away' | 'high' {
  switch (value) {
    case VENTILATION_MODE_VALUES.HOME:
      return 'home';
    case VENTILATION_MODE_VALUES.HIGH:
      return 'high';
    case VENTILATION_MODE_VALUES.AWAY:
    case VENTILATION_MODE_VALUES.STOP:
    default:
      return 'away';
  }
}

function formatModeSignalValue(value: number | undefined) {
  if (value === undefined || !Number.isFinite(value)) return '?';
  return Number.isInteger(value) ? String(value) : String(Number(value.toFixed(3)));
}

function valuesMatch(actual: number, expected: number) {
  return Math.abs(actual - expected) < 0.01;
}

function formatWriteValue(value: number | null) {
  return value === null ? 'NULL' : String(value);
}

// Real units expose dehumidification as either a positive fan-control demand or a
// slope-request flag, depending on which internal signal changes first.
function resolveDehumidificationActive(data: Record<string, number>): boolean | undefined {
  const fanControl = data.dehumidification_fan_control;
  const slopeRequest = data.dehumidification_request_by_slope;
  const hasFanControl = Number.isFinite(fanControl);
  const hasSlopeRequest = Number.isFinite(slopeRequest);

  if (!hasFanControl && !hasSlopeRequest) return undefined;

  return Boolean(
    (hasFanControl && fanControl > 0)
    || (hasSlopeRequest && Math.round(slopeRequest) === 1),
  );
}

function resolveBinaryFlag(value: number | undefined): boolean | undefined {
  if (value === undefined || !Number.isFinite(value)) return undefined;
  return Math.round(value) !== 0;
}

// The unit de-ices through two separate requests: one slows the heat exchanger rotor and one
// adjusts the fans. Either request means de-icing is running.
function resolveDeicingActive(data: Record<string, number>): boolean | undefined {
  const rotorActive = resolveBinaryFlag(data.deicing_rotor_active);
  const fanActive = resolveBinaryFlag(data.deicing_fan_active);
  if (rotorActive === undefined && fanActive === undefined) return undefined;
  return rotorActive === true || fanActive === true;
}

function formatTemperatureLabel(value: number): string {
  // Number() drops trailing zeros and turns -0 into 0.
  return `${Number(value.toFixed(1))} °C`;
}

function formatSecondsLabel(value: number): string {
  return `${Math.round(value)} s`;
}

function resolveFreeCoolingActive(data: Record<string, number>): boolean | undefined {
  const actualVentilationMode = data.free_cooling_actual_mode;
  if (actualVentilationMode === undefined || !Number.isFinite(actualVentilationMode)) {
    return undefined;
  }
  return Math.round(actualVentilationMode) === FREE_COOLING_ACTIVE_MODE_VALUE;
}

/**
 * The unit has no dedicated "stopped" flag. STOP is read back from the ventilation mode
 * register itself, which is how the Flexit BACnet ecosystem detects it. That register is
 * masked by the comfort button (it reports AWAY while comfort is off), so the heat
 * exchanger state reporting OFF is used as a second signal.
 */
function resolveVentilationStopped(data: Record<string, number>): boolean | undefined {
  const ventilationMode = data.ventilation_mode;
  const operationMode = data.operation_mode;
  const ventilationModeUsable = ventilationMode !== undefined && Number.isFinite(ventilationMode);
  const operationModeUsable = operationMode !== undefined && Number.isFinite(operationMode);
  if (!ventilationModeUsable && !operationModeUsable) return undefined;
  if (ventilationModeUsable && Math.round(ventilationMode) === VENTILATION_MODE_VALUES.STOP) {
    return true;
  }
  if (operationModeUsable && Math.round(operationMode) === OPERATION_MODE_VALUES.OFF) {
    return true;
  }
  return false;
}

export function normalizeTargetTemperature(value: number): number {
  const clamped = clamp(value, MIN_TARGET_TEMPERATURE_C, MAX_TARGET_TEMPERATURE_C);
  const stepped = Math.round(clamped / TARGET_TEMPERATURE_STEP_C) * TARGET_TEMPERATURE_STEP_C;
  return Number(stepped.toFixed(1));
}

export function normalizeFreeCoolingTemperature(value: unknown): number {
  const numeric = Number(value);
  if (!Number.isFinite(numeric)) {
    throw new Error('Free cooling temperature must be numeric');
  }

  const clamped = clamp(
    numeric,
    MIN_FREE_COOLING_TEMPERATURE_C,
    MAX_FREE_COOLING_TEMPERATURE_C,
  );
  if (clamped !== numeric) {
    throw new Error(
      `Free cooling temperature must be between ${MIN_FREE_COOLING_TEMPERATURE_C}`
      + ` and ${MAX_FREE_COOLING_TEMPERATURE_C} degC`,
    );
  }

  const stepped = Math.round(clamped / FREE_COOLING_TEMPERATURE_STEP_C)
    * FREE_COOLING_TEMPERATURE_STEP_C;
  return Number(stepped.toFixed(1));
}

export function normalizeFreeCoolingMinOnTimeSeconds(value: unknown): number {
  const numeric = Number(value);
  if (!Number.isFinite(numeric)) {
    throw new Error('Free cooling minimum on-time must be numeric');
  }

  const rounded = Math.round(numeric);
  if (
    rounded < MIN_FREE_COOLING_MIN_ON_TIME_SECONDS
    || rounded > MAX_FREE_COOLING_MIN_ON_TIME_SECONDS
  ) {
    throw new Error(
      `Free cooling minimum on-time must be between ${MIN_FREE_COOLING_MIN_ON_TIME_SECONDS}`
      + ` and ${MAX_FREE_COOLING_MIN_ON_TIME_SECONDS} seconds`,
    );
  }
  return rounded;
}

export function normalizeFreeCoolingDt(value: unknown): number {
  const numeric = Number(value);
  if (!Number.isFinite(numeric)) {
    throw new Error('Free cooling temperature difference must be numeric');
  }
  if (numeric < MIN_FREE_COOLING_DT_K || numeric > MAX_FREE_COOLING_DT_K) {
    throw new Error(
      `Free cooling temperature difference must be between ${MIN_FREE_COOLING_DT_K}`
      + ` and ${MAX_FREE_COOLING_DT_K} K`,
    );
  }

  const stepped = Math.round(numeric / FREE_COOLING_DT_STEP_K) * FREE_COOLING_DT_STEP_K;
  return Number(stepped.toFixed(1));
}

export function normalizeDeicingPercent(value: unknown): number {
  const numeric = Number(value);
  if (!Number.isFinite(numeric)) {
    throw new Error('De-icing speed must be numeric');
  }

  const rounded = Math.round(numeric);
  if (rounded < MIN_DEICING_PERCENT || rounded > MAX_DEICING_PERCENT) {
    throw new Error(
      `De-icing speed must be between ${MIN_DEICING_PERCENT} and ${MAX_DEICING_PERCENT} percent`,
    );
  }
  return rounded;
}

function tryNormalizeValue(
  value: unknown,
  normalize: (input: unknown) => number,
): number | undefined {
  try {
    return normalize(value);
  } catch {
    return undefined;
  }
}

export function normalizeFireplaceDurationMinutes(value: unknown): number {
  const numeric = Number(value);
  if (!Number.isFinite(numeric)) {
    throw new Error('Fireplace duration must be numeric');
  }

  const rounded = Math.round(numeric);
  if (
    rounded < MIN_FIREPLACE_DURATION_MINUTES
    || rounded > MAX_FIREPLACE_DURATION_MINUTES
  ) {
    throw new Error(
      `Fireplace duration must be between ${MIN_FIREPLACE_DURATION_MINUTES}`
      + ` and ${MAX_FIREPLACE_DURATION_MINUTES} minutes`,
    );
  }
  return rounded;
}

export function normalizeHighDurationMinutes(value: unknown): number {
  const numeric = Number(value);
  if (!Number.isFinite(numeric)) {
    throw new Error('High duration must be numeric');
  }

  const rounded = Math.round(numeric);
  if (
    rounded < MIN_HIGH_DURATION_MINUTES
    || rounded > MAX_HIGH_DURATION_MINUTES
  ) {
    throw new Error(
      `High duration must be between ${MIN_HIGH_DURATION_MINUTES}`
      + ` and ${MAX_HIGH_DURATION_MINUTES} minutes`,
    );
  }
  return rounded;
}

export function isFanProfileMode(value: unknown): value is FanProfileMode {
  return typeof value === 'string' && (FAN_PROFILE_MODES as readonly string[]).includes(value);
}

function readFanProfilePercent(value: unknown, mode: FanProfileMode, fan: FanProfileFan): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new FanProfileError(`Cannot read the ${FAN_MODE_LABELS[mode]} ${fan} setting. Try again.`);
  }
  return value;
}

export function normalizeFanProfilePercent(
  value: unknown,
  mode: FanProfileMode,
  fan: FanProfileFan,
): number {
  const numeric = Number(value);
  if (!Number.isFinite(numeric)) {
    throw new Error(`${mode} ${fan} fan profile must be numeric`);
  }

  const rounded = Math.round(numeric);
  if (rounded < MIN_FAN_PROFILE_PERCENT || rounded > MAX_FAN_PROFILE_PERCENT) {
    throw new Error(
      `${mode} ${fan} fan profile must be between ${MIN_FAN_PROFILE_PERCENT}`
      + ` and ${MAX_FAN_PROFILE_PERCENT} percent`,
    );
  }

  return rounded;
}

function selectExtractTemperature(primary?: number, alternate?: number): number | undefined {
  const primaryIsNumber = typeof primary === 'number' && Number.isFinite(primary);
  const alternateIsNumber = typeof alternate === 'number' && Number.isFinite(alternate);

  if (primaryIsNumber && primary !== 0) return primary;
  if (alternateIsNumber) return alternate;
  if (primaryIsNumber) return primary;
  return undefined;
}

export function filterIntervalMonthsToHours(months: number): number {
  return Math.round(months * FILTER_CHANGE_INTERVAL_HOURS_PER_MONTH);
}

export function filterIntervalHoursToMonths(
  hours: number,
  onClamp?: (message: string) => void,
): number {
  const rawMonths = Math.round(hours / FILTER_CHANGE_INTERVAL_HOURS_PER_MONTH);
  const clampedMonths = clamp(
    rawMonths,
    MIN_FILTER_CHANGE_INTERVAL_MONTHS,
    MAX_FILTER_CHANGE_INTERVAL_MONTHS,
  );
  if (rawMonths !== clampedMonths && onClamp) {
    onClamp(
      `[UnitRegistry] Clamped filter interval from ${rawMonths} months`
      + ` (${hours}h) to ${clampedMonths} months`,
    );
  }
  return clampedMonths;
}

export interface CloudTransportConfig {
  plantId: string;
  client: FlexitCloudClient;
}

interface UnitState {
  unitId: string;
  serial: string;
  transport: 'bacnet' | 'cloud';
  cloud?: CloudTransportConfig;
  unsupportedCloudPollPaths: Set<string>;
  devices: Set<FlexitDevice>;
  pollInterval: ReturnType<typeof setInterval> | null;
  rediscoverInterval: ReturnType<typeof setInterval> | null;
  pollInFlight: boolean;
  pollGeneration: number;
  cloudPollPromise?: Promise<void>;
  ip: string;
  bacnetPort: number;
  writeQueue: Promise<void>;
  probeValues: Map<string, number>;
  blockedWrites: Set<string>;
  pendingWriteErrors: Map<string, { value: number | null; code: number }>;
  lastWriteValues: Map<string, { value: number | null; at: number }>;
  lastPollAt?: number;
  writeContext: Map<string, { value: number; mode: string; at: number }>;
  deferredMode?: 'fireplace';
  deferredSince?: number;
  expectedMode?: string;
  expectedModeAt?: number;
  lastMismatchKey?: string;
  consecutiveFailures: number;
  available: boolean;
  currentFanSetpointMode?: FanProfileMode;
  currentFanSetpoints: Partial<Record<FanProfileFan, number>>;
  currentFanSetpointsInitialized: boolean;
  dehumidificationActive?: boolean;
  dehumidificationStateInitialized: boolean;
  freeCoolingActive?: boolean;
  freeCoolingStateInitialized: boolean;
  ventilationStopped?: boolean;
  ventilationStoppedStateInitialized: boolean;
  heatingCoilEnabled?: boolean;
  heatingCoilStateInitialized: boolean;
}

export type ModeWidgetTemporaryMode = 'temporary_high' | 'fireplace' | 'cooker_hood';
export type ModeWidgetModeState = 'active' | 'off' | 'disabled' | 'unknown';

export interface ModeWidgetModeStatus {
  id: string;
  label: string;
  active: boolean;
  state: ModeWidgetModeState;
  detail: string;
  tone: 'primary' | 'success' | 'warning' | 'neutral';
}

export interface ModeWidgetReading {
  label: string;
  value: number;
  unit: string;
}

export interface ModeWidgetTemporaryStatus {
  id: ModeWidgetTemporaryMode;
  label: string;
  detail: string;
  remainingMinutes?: number;
}

export interface ModeWidgetSnapshot {
  unitId: string;
  transport: UnitState['transport'];
  available: boolean;
  stale: boolean;
  lastPollAt?: string;
  fanMode?: FanProfileMode;
  fanModeLabel: string;
  fanModeDetail: string;
  temporaryMode?: ModeWidgetTemporaryStatus;
  modes: ModeWidgetModeStatus[];
  readings: ModeWidgetReading[];
}

interface PollParseTarget {
  data: Record<string, number>;
  extractTempPrimary?: number;
  extractTempAlt?: number;
}

const mapPollValue = (
  dataKey: string,
  transform?: (value: number) => number,
) => (
  value: number,
  target: PollParseTarget,
) => {
  target.data[dataKey] = transform ? transform(value) : value;
};

interface WriteOptions {
  maxSegments: number;
  maxApdu: number;
  priority: number;
}

interface WriteUpdate {
  objectId: { type: number; instance: number };
  tag: number;
  value: number | null;
  priority?: number | null;
}

interface FanModeWriteContext {
  unit: UnitState;
  mode: string;
  writeOptions: WriteOptions;
  client: any;
  ventilationModeKey: string;
  comfortButtonKey: string;
}

type RegistryLogger = RuntimeLogger;

function formatErrorMessage(err: unknown): string {
  if (err instanceof Error) {
    return err.message;
  }
  if (typeof err === 'string') {
    return err;
  }
  if (typeof err === 'object' && err !== null) {
    return JSON.stringify(err);
  }
  return String(err);
}

function formatCloudPathForLog(path: string): string {
  const objectId = cloudPathToBacnetObject(path);
  if (!Number.isFinite(objectId.type) || !Number.isFinite(objectId.instance)) {
    return path;
  }
  return `${path} (${objectId.type}:${objectId.instance})`;
}

function sampleCloudPathsForLog(paths: string[], limit = 5): string[] {
  return paths.slice(0, limit).map(formatCloudPathForLog);
}

interface RegistryDependencies {
  getBacnetClient(port: number): any;
  discoverFlexitUnits: typeof discoverFlexitUnits;
  writeTimeoutMs?: number;
}

interface FanSetpointChangedEvent {
  device: FlexitDevice;
  fan: FanProfileFan;
  mode: FanProfileMode;
  setpointPercent: number;
}

interface HeatingCoilStateChangedEvent {
  device: FlexitDevice;
  enabled: boolean;
}

interface DehumidificationStateChangedEvent {
  device: FlexitDevice;
  active: boolean;
}

interface FreeCoolingStateChangedEvent {
  device: FlexitDevice;
  active: boolean;
}

interface VentilationStoppedStateChangedEvent {
  device: FlexitDevice;
  stopped: boolean;
}

function presentValueRequest(objectId: { type: number; instance: number }) {
  return {
    objectId,
    properties: [{ id: PRESENT_VALUE_ID }],
  };
}

// The core poll request — only objects that drive device capabilities.
function buildPollRequest() {
  return [
    // Thermostat capabilities
    presentValueRequest(TARGET_TEMPERATURE_OBJECTS.home), // Setpoint HOME
    presentValueRequest(TARGET_TEMPERATURE_OBJECTS.away), // Setpoint AWAY
    presentValueRequest({ type: OBJECT_TYPE.ANALOG_INPUT, instance: 4 }), // Supply Temp
    presentValueRequest({ type: OBJECT_TYPE.ANALOG_INPUT, instance: 1 }), // Outdoor Temp
    presentValueRequest({ type: OBJECT_TYPE.ANALOG_INPUT, instance: 11 }), // Exhaust Temp
    presentValueRequest({
      type: OBJECT_TYPE.ANALOG_INPUT,
      instance: EXTRACT_AIR_TEMPERATURE_PRIMARY_INSTANCE,
    }), // Extract Temp (primary mapping)
    presentValueRequest({
      type: OBJECT_TYPE.ANALOG_INPUT,
      instance: EXTRACT_AIR_TEMPERATURE_ALT_INSTANCE,
    }), // Extract Temp (alternate mapping)
    presentValueRequest({ type: OBJECT_TYPE.ANALOG_INPUT, instance: 96 }), // Humidity
    presentValueRequest({ type: OBJECT_TYPE.ANALOG_VALUE, instance: 194 }), // Heater Power
    presentValueRequest(BACNET_OBJECTS.heatingCoilEnable), // Heating coil enable
    presentValueRequest(BACNET_OBJECTS.heatExchangerSpeed), // Rotor speed %

    // Fan capabilities
    presentValueRequest({ type: OBJECT_TYPE.ANALOG_INPUT, instance: 5 }), // Fan RPM Supply
    presentValueRequest({ type: OBJECT_TYPE.ANALOG_INPUT, instance: 12 }), // Fan RPM Extract
    presentValueRequest({ type: OBJECT_TYPE.ANALOG_OUTPUT, instance: 3 }), // Fan Speed % Supply
    presentValueRequest({ type: OBJECT_TYPE.ANALOG_OUTPUT, instance: 4 }), // Fan Speed % Extract
    presentValueRequest(BACNET_OBJECTS.dehumidificationFanControl),
    presentValueRequest(BACNET_OBJECTS.dehumidificationSlopeRequest),
    presentValueRequest(BACNET_OBJECTS.freeCoolingEnabled),
    presentValueRequest(BACNET_OBJECTS.freeCoolingTemperatureSetpoint),
    presentValueRequest(BACNET_OBJECTS.freeCoolingOutsideTemperatureLimit),
    presentValueRequest(BACNET_OBJECTS.freeCoolingMinOnTime),
    presentValueRequest(BACNET_OBJECTS.deicingEnabled),
    presentValueRequest(BACNET_OBJECTS.deicingRotorActive),
    presentValueRequest(BACNET_OBJECTS.deicingFanActive),
    // Free cooling dT, de-icing speeds, and the read-only de-icing and temperature control values
    ...POLLED_SETTING_POINTS.map((point) => presentValueRequest(point.objectId)),
    presentValueRequest(FAN_PROFILE_OBJECTS.home.supply), // Setpoint supply HOME
    presentValueRequest(FAN_PROFILE_OBJECTS.home.exhaust), // Setpoint exhaust HOME
    presentValueRequest(FAN_PROFILE_OBJECTS.away.supply), // Setpoint supply AWAY
    presentValueRequest(FAN_PROFILE_OBJECTS.away.exhaust), // Setpoint exhaust AWAY
    presentValueRequest(FAN_PROFILE_OBJECTS.high.supply), // Setpoint supply HIGH
    presentValueRequest(FAN_PROFILE_OBJECTS.high.exhaust), // Setpoint exhaust HIGH
    presentValueRequest(FAN_PROFILE_OBJECTS.fireplace.supply), // Setpoint supply FIREPLACE
    presentValueRequest(FAN_PROFILE_OBJECTS.fireplace.exhaust), // Setpoint exhaust FIREPLACE
    presentValueRequest(FAN_PROFILE_OBJECTS.cooker.supply), // Setpoint supply COOKER
    presentValueRequest(FAN_PROFILE_OBJECTS.cooker.exhaust), // Setpoint exhaust COOKER
    presentValueRequest({ type: OBJECT_TYPE.ANALOG_VALUE, instance: 285 }), // Filter Time
    presentValueRequest({ type: OBJECT_TYPE.ANALOG_VALUE, instance: 286 }), // Filter Limit

    // Mode / comfort
    presentValueRequest(BACNET_OBJECTS.comfortButton),
    presentValueRequest(BACNET_OBJECTS.comfortButtonDelay),
    presentValueRequest(BACNET_OBJECTS.actualVentilationMode),
    presentValueRequest(BACNET_OBJECTS.ventilationMode),
    presentValueRequest(BACNET_OBJECTS.operationMode),
    presentValueRequest(BACNET_OBJECTS.rapidVentilationTrigger),
    presentValueRequest(BACNET_OBJECTS.rapidVentilationRuntime),
    presentValueRequest(BACNET_OBJECTS.fireplaceVentilationTrigger),
    presentValueRequest(BACNET_OBJECTS.fireplaceVentilationRuntime),
    presentValueRequest(BACNET_OBJECTS.rapidVentilationState),
    presentValueRequest(BACNET_OBJECTS.fireplaceState),
    presentValueRequest(BACNET_OBJECTS.rapidVentilationRemaining),
    presentValueRequest(BACNET_OBJECTS.fireplaceVentilationRemaining),
    presentValueRequest({ type: OBJECT_TYPE.ANALOG_VALUE, instance: 2005 }), // Remaining temp vent op
    presentValueRequest({ type: OBJECT_TYPE.ANALOG_VALUE, instance: 2125 }), // Operating mode input from RF
    presentValueRequest({ type: OBJECT_TYPE.BINARY_VALUE, instance: 574 }), // Delay for away active
  ];
}

const POLL_VALUE_MAPPINGS: Record<string, (value: number, target: PollParseTarget) => void> = {
  [objectKey(
    BACNET_OBJECTS.heatExchangerSpeed.type,
    BACNET_OBJECTS.heatExchangerSpeed.instance,
  )]: mapPollValue('measure_heat_exchanger_speed_percent'),
  [objectKey(
    TARGET_TEMPERATURE_OBJECTS.home.type,
    TARGET_TEMPERATURE_OBJECTS.home.instance,
  )]: mapPollValue(TARGET_TEMPERATURE_DATA_KEYS.home),
  [objectKey(
    TARGET_TEMPERATURE_OBJECTS.away.type,
    TARGET_TEMPERATURE_OBJECTS.away.instance,
  )]: mapPollValue(TARGET_TEMPERATURE_DATA_KEYS.away),
  [objectKey(OBJECT_TYPE.ANALOG_INPUT, 4)]: mapPollValue('measure_temperature'),
  [objectKey(OBJECT_TYPE.ANALOG_INPUT, 1)]: mapPollValue('measure_temperature.outdoor'),
  [objectKey(OBJECT_TYPE.ANALOG_INPUT, 11)]: mapPollValue('measure_temperature.exhaust'),
  [objectKey(OBJECT_TYPE.ANALOG_INPUT, EXTRACT_AIR_TEMPERATURE_PRIMARY_INSTANCE)]: (
    value,
    target,
  ) => {
    target.extractTempPrimary = value;
  },
  [objectKey(OBJECT_TYPE.ANALOG_INPUT, EXTRACT_AIR_TEMPERATURE_ALT_INSTANCE)]: (
    value,
    target,
  ) => {
    target.extractTempAlt = value;
  },
  [objectKey(OBJECT_TYPE.ANALOG_INPUT, 96)]: mapPollValue('measure_humidity'),
  [objectKey(OBJECT_TYPE.ANALOG_VALUE, 194)]: mapPollValue(
    'measure_power',
    (value) => value * 1000,
  ),
  [HEATING_COIL_ENABLE_KEY]: mapPollValue('heating_coil_enabled'),
  [objectKey(OBJECT_TYPE.ANALOG_INPUT, 5)]: mapPollValue('measure_motor_rpm'),
  [objectKey(OBJECT_TYPE.ANALOG_INPUT, 12)]: mapPollValue('measure_motor_rpm.extract'),
  [objectKey(OBJECT_TYPE.ANALOG_OUTPUT, 3)]: mapPollValue('measure_fan_speed_percent'),
  [objectKey(OBJECT_TYPE.ANALOG_OUTPUT, 4)]: mapPollValue('measure_fan_speed_percent.extract'),
  [DEHUMIDIFICATION_FAN_CONTROL_KEY]: mapPollValue('dehumidification_fan_control'),
  [DEHUMIDIFICATION_SLOPE_REQUEST_KEY]: mapPollValue('dehumidification_request_by_slope'),
  [FREE_COOLING_ENABLED_KEY]: mapPollValue('free_cooling_enabled'),
  [FREE_COOLING_TEMPERATURE_SETPOINT_KEY]: mapPollValue('free_cooling_temperature_setpoint'),
  [FREE_COOLING_OUTSIDE_TEMPERATURE_LIMIT_KEY]: mapPollValue('free_cooling_outside_temperature_limit'),
  [FREE_COOLING_MIN_ON_TIME_KEY]: mapPollValue('free_cooling_min_on_time_seconds'),
  [DEICING_ENABLED_KEY]: mapPollValue(DEICING_ENABLED_SETTING),
  [DEICING_ROTOR_ACTIVE_KEY]: mapPollValue('deicing_rotor_active'),
  [DEICING_FAN_ACTIVE_KEY]: mapPollValue('deicing_fan_active'),
  ...Object.fromEntries(POLLED_SETTING_POINTS.map((point) => [
    objectIdKey(point.objectId),
    mapPollValue(point.settingKey),
  ])),
  [objectKey(
    FAN_PROFILE_OBJECTS.home.supply.type,
    FAN_PROFILE_OBJECTS.home.supply.instance,
  )]: mapPollValue('fan_profile.home.supply'),
  [objectKey(
    FAN_PROFILE_OBJECTS.home.exhaust.type,
    FAN_PROFILE_OBJECTS.home.exhaust.instance,
  )]: mapPollValue('fan_profile.home.exhaust'),
  [objectKey(
    FAN_PROFILE_OBJECTS.away.supply.type,
    FAN_PROFILE_OBJECTS.away.supply.instance,
  )]: mapPollValue('fan_profile.away.supply'),
  [objectKey(
    FAN_PROFILE_OBJECTS.away.exhaust.type,
    FAN_PROFILE_OBJECTS.away.exhaust.instance,
  )]: mapPollValue('fan_profile.away.exhaust'),
  [objectKey(
    FAN_PROFILE_OBJECTS.high.supply.type,
    FAN_PROFILE_OBJECTS.high.supply.instance,
  )]: mapPollValue('fan_profile.high.supply'),
  [objectKey(
    FAN_PROFILE_OBJECTS.high.exhaust.type,
    FAN_PROFILE_OBJECTS.high.exhaust.instance,
  )]: mapPollValue('fan_profile.high.exhaust'),
  [objectKey(
    FAN_PROFILE_OBJECTS.fireplace.supply.type,
    FAN_PROFILE_OBJECTS.fireplace.supply.instance,
  )]: mapPollValue('fan_profile.fireplace.supply'),
  [objectKey(
    FAN_PROFILE_OBJECTS.fireplace.exhaust.type,
    FAN_PROFILE_OBJECTS.fireplace.exhaust.instance,
  )]: mapPollValue('fan_profile.fireplace.exhaust'),
  [objectKey(
    FAN_PROFILE_OBJECTS.cooker.supply.type,
    FAN_PROFILE_OBJECTS.cooker.supply.instance,
  )]: mapPollValue('fan_profile.cooker.supply'),
  [objectKey(
    FAN_PROFILE_OBJECTS.cooker.exhaust.type,
    FAN_PROFILE_OBJECTS.cooker.exhaust.instance,
  )]: mapPollValue('fan_profile.cooker.exhaust'),
  [objectKey(OBJECT_TYPE.ANALOG_VALUE, 285)]: mapPollValue('filter_time'),
  [objectKey(OBJECT_TYPE.ANALOG_VALUE, 286)]: mapPollValue('filter_limit'),
  [objectKey(OBJECT_TYPE.BINARY_VALUE, 50)]: mapPollValue('comfort_button'),
  [objectKey(OBJECT_TYPE.POSITIVE_INTEGER_VALUE, 318)]: mapPollValue('comfort_delay'),
  [ACTUAL_VENTILATION_MODE_KEY]: mapPollValue('free_cooling_actual_mode'),
  [objectKey(OBJECT_TYPE.MULTI_STATE_VALUE, 42)]: mapPollValue('ventilation_mode'),
  [objectKey(OBJECT_TYPE.MULTI_STATE_VALUE, 361)]: mapPollValue('operation_mode'),
  [objectKey(
    BACNET_OBJECTS.fireplaceVentilationRuntime.type,
    BACNET_OBJECTS.fireplaceVentilationRuntime.instance,
  )]: mapPollValue(FIREPLACE_DURATION_DATA_KEY),
  [objectKey(
    BACNET_OBJECTS.rapidVentilationRuntime.type,
    BACNET_OBJECTS.rapidVentilationRuntime.instance,
  )]: mapPollValue(HIGH_DURATION_DATA_KEY),
  [objectKey(OBJECT_TYPE.BINARY_VALUE, 15)]: mapPollValue('rapid_active'),
  [objectKey(OBJECT_TYPE.BINARY_VALUE, 400)]: mapPollValue('fireplace_active'),
  [objectKey(OBJECT_TYPE.BINARY_VALUE, 574)]: mapPollValue('away_delay_active'),
  [objectKey(OBJECT_TYPE.ANALOG_VALUE, 2005)]: mapPollValue('remaining_temp_vent_op'),
  [objectKey(OBJECT_TYPE.ANALOG_VALUE, 2031)]: mapPollValue('remaining_rapid_vent'),
  [objectKey(OBJECT_TYPE.ANALOG_VALUE, 2038)]: mapPollValue('remaining_fireplace_vent'),
  [objectKey(OBJECT_TYPE.ANALOG_VALUE, 2125)]: mapPollValue('mode_rf_input'),
};

const POLL_REQUEST = buildPollRequest();

export class UnitRegistry {
    private units: Map<string, UnitState> = new Map();
    private logger?: RegistryLogger;
    private legacyLogger?: { log(...args: any[]): void; error(...args: any[]): void };
    private fallbackLogger?: RegistryLogger;
    private fallbackLoggerDevice?: FlexitDevice;
    private readonly dependencies: RegistryDependencies;
    private fanSetpointChangedHandler?: (event: FanSetpointChangedEvent) => void;
    private dehumidificationStateChangedHandler?: (event: DehumidificationStateChangedEvent) => void;
    private freeCoolingStateChangedHandler?: (event: FreeCoolingStateChangedEvent) => void;
    private ventilationStoppedStateChangedHandler?: (
      event: VentilationStoppedStateChangedEvent,
    ) => void;
    private heatingCoilStateChangedHandler?: (event: HeatingCoilStateChangedEvent) => void;

    constructor(dependencies?: Partial<RegistryDependencies>) {
      this.dependencies = {
        getBacnetClient,
        discoverFlexitUnits,
        ...dependencies,
      };
    }

    setLogger(logger: RegistryLogger | { log(...args: any[]): void; error(...args: any[]): void }) {
      if (logger instanceof RuntimeLogger) {
        this.logger = logger;
        this.legacyLogger = undefined;
      } else {
        this.legacyLogger = logger;
        this.logger = undefined;
      }
      this.fallbackLogger = undefined;
      this.fallbackLoggerDevice = undefined;
      this.syncBacnetLogger();
    }

    setFanSetpointChangedHandler(handler?: (event: FanSetpointChangedEvent) => void) {
      this.fanSetpointChangedHandler = handler;
    }

    setDehumidificationStateChangedHandler(
      handler?: (event: DehumidificationStateChangedEvent) => void,
    ) {
      this.dehumidificationStateChangedHandler = handler;
    }

    setFreeCoolingStateChangedHandler(handler?: (event: FreeCoolingStateChangedEvent) => void) {
      this.freeCoolingStateChangedHandler = handler;
    }

    setVentilationStoppedStateChangedHandler(
      handler?: (event: VentilationStoppedStateChangedEvent) => void,
    ) {
      this.ventilationStoppedStateChangedHandler = handler;
    }

    setHeatingCoilStateChangedHandler(handler?: (event: HeatingCoilStateChangedEvent) => void) {
      this.heatingCoilStateChangedHandler = handler;
    }

    private syncBacnetLogger() {
      const logger = this.getLogger();
      if (typeof setBacnetLogger === 'function' && logger) {
        setBacnetLogger(logger.child({ component: 'bacnet' }));
      }
    }

    private getAnyDevice(): FlexitDevice | undefined {
      for (const unit of this.units.values()) {
        const first = unit.devices.values().next();
        if (!first.done) return first.value;
      }
      return undefined;
    }

    private getLogger() {
      if (this.logger) return this.logger;
      if (this.legacyLogger) {
        if (!this.fallbackLogger) {
          this.fallbackLogger = createRuntimeLogger(this.legacyLogger, { component: 'registry' });
        }
        return this.fallbackLogger;
      }
      const device = this.getAnyDevice();
      if (!device) return undefined;
      if (!this.fallbackLogger || this.fallbackLoggerDevice !== device) {
        this.fallbackLogger = createRuntimeLogger(device, { component: 'registry' });
        this.fallbackLoggerDevice = device;
      }
      return this.fallbackLogger;
    }

    private log(...args: any[]) {
      if (this.legacyLogger) {
        this.legacyLogger.log(...args);
        return;
      }
      const logger = this.getLogger();
      if (!logger) {
        this.getAnyDevice()?.log(...args);
        return;
      }
      const { msg, error, fields } = this.normalizeLegacyLogArguments(args, 'info');
      if (error !== undefined) {
        logger.error('registry.legacy.info_with_error', msg, error, fields);
        return;
      }
      logger.info('registry.legacy.info', msg, fields);
    }

    private error(...args: any[]) {
      if (this.legacyLogger) {
        this.legacyLogger.error(...args);
        return;
      }
      const logger = this.getLogger();
      if (!logger) {
        this.getAnyDevice()?.error(...args);
        return;
      }
      const { msg, error, fields } = this.normalizeLegacyLogArguments(args, 'error');
      logger.error('registry.legacy.error', msg, error, fields);
    }

    private normalizeLegacyLogArguments(args: any[], level: 'info' | 'error') {
      const [first, ...rest] = args;
      const msg = typeof first === 'string'
        ? first
        : 'Registry log emitted without a string message';
      let error: unknown;
      const details: unknown[] = [];

      if (typeof first !== 'string') {
        if (first instanceof Error) {
          error = first;
        } else {
          details.push(first);
        }
      }

      const [candidateError, ...remaining] = rest;
      if (candidateError !== undefined) {
        const treatAsError = level === 'error'
          || candidateError instanceof Error
          || (typeof first !== 'string' && error === undefined);
        if (treatAsError) {
          error = candidateError;
          details.push(...remaining);
        } else {
          details.push(candidateError, ...remaining);
        }
      }

      const fields: LogFields = {};
      if (details.length === 1) {
        fields.details = details[0] as any;
      } else if (details.length > 1) {
        fields.details = details as any;
      }
      return { msg, error, fields };
    }

    private logDetachedPromiseError(
      promise: Promise<unknown>,
      message: string | (() => string),
    ) {
      promise.catch((error) => {
        this.error(typeof message === 'function' ? message() : message, error);
      });
    }

    register(unitId: string, device: FlexitDevice) {
      let unit = this.units.get(unitId);
      if (!unit) {
        const ip = String(device.getSetting(BACNET_IP_SETTING) || '').trim();
        const bacnetPort = normalizeBacnetPort(device.getSetting(BACNET_PORT_SETTING)) ?? 47808;
        const serial = String(device.getSetting('serial') || '');

        unit = {
          unitId,
          serial,
          transport: 'bacnet' as const,
          unsupportedCloudPollPaths: new Set(),
          devices: new Set(),
          pollInterval: null,
          rediscoverInterval: null,
          pollInFlight: false,
          pollGeneration: 0,
          ip,
          bacnetPort,
          writeQueue: Promise.resolve(),
          probeValues: new Map(),
          blockedWrites: new Set(),
          pendingWriteErrors: new Map(),
          lastWriteValues: new Map(),
          lastPollAt: undefined,
          writeContext: new Map(),
          deferredMode: undefined,
          deferredSince: undefined,
          expectedMode: undefined,
          expectedModeAt: undefined,
          lastMismatchKey: undefined,
          consecutiveFailures: 0,
          available: true,
          currentFanSetpointMode: undefined,
          currentFanSetpoints: {},
          currentFanSetpointsInitialized: false,
          dehumidificationActive: undefined,
          dehumidificationStateInitialized: false,
          freeCoolingActive: undefined,
          freeCoolingStateInitialized: false,
          ventilationStopped: undefined,
          ventilationStoppedStateInitialized: false,
          heatingCoilEnabled: undefined,
          heatingCoilStateInitialized: false,
        };
        this.units.set(unitId, unit);
        this.getLogger()?.info('registry.unit.registered', 'Registered BACnet unit with registry', {
          unitId,
          transport: 'bacnet',
          ip,
          bacnetPort,
          serial,
        });

        // Start polling immediately
        this.pollUnit(unitId);
        unit.pollInterval = setInterval(() => this.pollUnit(unitId, true), POLL_INTERVAL_MS);
      }
      unit.devices.add(device);
      if (!this.logger) this.syncBacnetLogger();
    }

    registerCloud(
      unitId: string,
      device: FlexitDevice,
      config: CloudTransportConfig,
    ): FlexitCloudClient {
      let unit = this.units.get(unitId);
      if (unit && unit.transport !== 'cloud') {
        throw new Error(
          `Unit ${unitId} is already registered with transport`
          + ` '${unit.transport}' — cannot register as cloud`,
        );
      }
      if (unit) {
        if (unit.cloud!.plantId !== config.plantId) {
          config.client.destroy();
          throw new Error(
            `Unit ${unitId} already registered with plantId`
            + ` '${unit.cloud!.plantId}' — cannot register with '${config.plantId}'`,
          );
        }
        config.client.destroy();
      } else {
        unit = {
          unitId,
          serial: '',
          transport: 'cloud' as const,
          cloud: config,
          unsupportedCloudPollPaths: new Set(),
          devices: new Set(),
          pollInterval: null,
          rediscoverInterval: null,
          pollInFlight: false,
          pollGeneration: 0,
          ip: '',
          bacnetPort: 0,
          writeQueue: Promise.resolve(),
          probeValues: new Map(),
          blockedWrites: new Set(),
          pendingWriteErrors: new Map(),
          lastWriteValues: new Map(),
          lastPollAt: undefined,
          writeContext: new Map(),
          deferredMode: undefined,
          deferredSince: undefined,
          expectedMode: undefined,
          expectedModeAt: undefined,
          lastMismatchKey: undefined,
          consecutiveFailures: 0,
          available: true,
          currentFanSetpointMode: undefined,
          currentFanSetpoints: {},
          currentFanSetpointsInitialized: false,
          dehumidificationActive: undefined,
          dehumidificationStateInitialized: false,
          freeCoolingActive: undefined,
          freeCoolingStateInitialized: false,
          ventilationStopped: undefined,
          ventilationStoppedStateInitialized: false,
          heatingCoilEnabled: undefined,
          heatingCoilStateInitialized: false,
        };
        this.units.set(unitId, unit);
        this.getLogger()?.info('registry.unit.registered', 'Registered cloud unit with registry', {
          unitId,
          transport: 'cloud',
          plantId: config.plantId,
        });

        this.startCloudPolling(unit);
      }
      unit.devices.add(device);
      return unit.cloud!.client;
    }

    hasCloudUnit(unitId: string): boolean {
      const unit = this.units.get(unitId);
      return !!unit && unit.transport === 'cloud' && !!unit.cloud;
    }

    restoreCloudAuth(unitId: string, token: import('./flexitCloudClient').CloudToken) {
      const unit = this.units.get(unitId);
      if (!unit || unit.transport !== 'cloud' || !unit.cloud) {
        throw new Error(`Unit ${unitId} is not a registered cloud unit`);
      }

      const mergedToken = { ...token };
      if (!mergedToken.refreshToken) {
        const existing = unit.cloud.client.getToken();
        if (existing?.refreshToken) {
          mergedToken.refreshToken = existing.refreshToken;
        }
      }
      unit.cloud.client.restoreToken(mergedToken);
      unit.available = true;
      unit.consecutiveFailures = 0;

      for (const device of unit.devices) {
        this.logDetachedPromiseError(
          device.setAvailable(),
          `[UnitRegistry] Failed to set device available for ${unitId}:`,
        );
      }

      if (!unit.pollInterval) {
        this.startCloudPolling(unit);
      }
    }

    private startCloudPolling(unit: UnitState) {
      const { unitId } = unit;
      this.getLogger()?.info('registry.cloud_polling.started', 'Started cloud polling loop', {
        unitId,
        plantId: unit.cloud?.plantId,
        intervalMs: CLOUD_POLL_INTERVAL_MS,
      });
      this.cloudPollUnit(unit).catch((err) => {
        this.log(`[UnitRegistry] Cloud poll failed for ${unitId}:`, err);
      });
      unit.pollInterval = setInterval(() => {
        this.cloudPollUnit(unit).catch((err) => {
          this.log(`[UnitRegistry] Cloud poll failed for ${unitId}:`, err);
        });
      }, CLOUD_POLL_INTERVAL_MS);
    }

    unregister(unitId: string, device: FlexitDevice) {
      const unit = this.units.get(unitId);
      if (unit) {
        unit.devices.delete(device);
        if (unit.devices.size === 0) {
          if (unit.pollInterval) clearInterval(unit.pollInterval);
          if (unit.rediscoverInterval) clearInterval(unit.rediscoverInterval);
          this.cancelInFlightPoll(unit);
          if (unit.transport === 'cloud' && unit.cloud) {
            unit.cloud.client.destroy();
          }
          this.units.delete(unitId);
          if (this.fallbackLoggerDevice === device) {
            this.fallbackLogger = undefined;
            this.fallbackLoggerDevice = undefined;
          }
          this.getLogger()?.info(
            'registry.unit.unregistered',
            'Removed unit from registry after last device was deleted',
            {
              unitId,
              transport: unit.transport,
            },
          );
        }
      }
    }

    /**
     * Tear down all units — clears all intervals.
     * Used for testing and app shutdown.
     */
    destroy() {
      for (const unit of this.units.values()) {
        if (unit.pollInterval) clearInterval(unit.pollInterval);
        if (unit.rediscoverInterval) clearInterval(unit.rediscoverInterval);
        this.cancelInFlightPoll(unit);
        if (unit.transport === 'cloud' && unit.cloud) {
          unit.cloud.client.destroy();
        }
      }
      this.units.clear();
    }

    private cancelInFlightPoll(unit: UnitState) {
      unit.pollGeneration++;
      unit.pollInFlight = false;
    }

    getModeWidgetSnapshot(unitId: string): ModeWidgetSnapshot {
      const unit = this.units.get(unitId);
      if (!unit) throw new Error('Unit not found');

      const data = this.getModeWidgetData(unit);
      const fanMode = this.resolveFanModeFromSignals(data);
      const ventilationStopped = resolveVentilationStopped(data);
      const temporaryMode = ventilationStopped
        ? undefined
        : this.getModeWidgetTemporaryMode(unit, data, fanMode);
      const staleAfterMs = unit.transport === 'cloud'
        ? CLOUD_POLL_INTERVAL_MS * 3
        : POLL_INTERVAL_MS * 3;
      const stale = unit.lastPollAt === undefined || Date.now() - unit.lastPollAt > staleAfterMs;

      return {
        unitId,
        transport: unit.transport,
        available: unit.available,
        stale,
        lastPollAt: unit.lastPollAt === undefined ? undefined : new Date(unit.lastPollAt).toISOString(),
        fanMode,
        fanModeLabel: this.getModeWidgetFanModeLabel(fanMode, ventilationStopped),
        fanModeDetail: this.getModeWidgetFanModeDetail(
          unit, fanMode, temporaryMode, ventilationStopped,
        ),
        temporaryMode,
        modes: this.getModeWidgetModes(unit, data, fanMode, { temporaryMode, ventilationStopped }),
        readings: this.getModeWidgetReadings(unit, data, fanMode),
      };
    }

    private getModeWidgetData(unit: UnitState): Record<string, number> {
      const data: Record<string, number> = {};
      const mappings = [
        [COMFORT_BUTTON_KEY, 'comfort_button'],
        [VENTILATION_MODE_KEY, 'ventilation_mode'],
        [OPERATION_MODE_KEY, 'operation_mode'],
        [RAPID_ACTIVE_KEY, 'rapid_active'],
        [FIREPLACE_ACTIVE_KEY, 'fireplace_active'],
        [TEMP_VENT_REMAINING_KEY, 'remaining_temp_vent_op'],
        [RAPID_REMAINING_KEY, 'remaining_rapid_vent'],
        [FIREPLACE_REMAINING_KEY, 'remaining_fireplace_vent'],
        [MODE_RF_INPUT_KEY, 'mode_rf_input'],
        [COOKER_HOOD_KEY, 'cooker_hood'],
        [ACTUAL_VENTILATION_MODE_KEY, 'free_cooling_actual_mode'],
        [FREE_COOLING_ENABLED_KEY, 'free_cooling_enabled'],
        [DEHUMIDIFICATION_FAN_CONTROL_KEY, 'dehumidification_fan_control'],
        [DEHUMIDIFICATION_SLOPE_REQUEST_KEY, 'dehumidification_request_by_slope'],
      ] as const;

      for (const [probeKey, dataKey] of mappings) {
        this.copyModeWidgetProbeValue(unit, data, probeKey, dataKey);
      }
      this.copyTargetTemperatureProbeValues(unit, data);
      return data;
    }

    private copyTargetTemperatureProbeValues(unit: UnitState, data: Record<string, number>) {
      for (const mode of ['home', 'away'] as const) {
        const objectId = TARGET_TEMPERATURE_OBJECTS[mode];
        const probeKey = objectKey(objectId.type, objectId.instance);
        this.copyModeWidgetProbeValue(unit, data, probeKey, TARGET_TEMPERATURE_DATA_KEYS[mode]);
      }
    }

    private copyModeWidgetProbeValue(
      unit: UnitState,
      data: Record<string, number>,
      probeKey: string,
      dataKey: string,
    ) {
      const value = this.getModeWidgetProbeNumber(unit, probeKey);
      if (value !== undefined) data[dataKey] = value;
    }

    private getModeWidgetProbeNumber(unit: UnitState, key: string): number | undefined {
      const value = unit.probeValues.get(key);
      return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
    }

    private getModeWidgetTemporaryMode(
      unit: UnitState,
      data: Record<string, number>,
      fanMode: FanProfileMode | undefined,
    ): ModeWidgetTemporaryStatus | undefined {
      if (this.isModeWidgetCookerActive(data, fanMode)) {
        return { id: 'cooker_hood', label: 'Cooker hood', detail: 'Temporary ventilation' };
      }

      const fireplaceRemaining = this.getPositiveRoundedMinutes(data.remaining_fireplace_vent);
      if (this.isModeWidgetFireplaceActive(data, fanMode)) {
        return this.getModeWidgetTemporaryStatus('fireplace', 'Fireplace', fireplaceRemaining);
      }

      const highRemaining = this.getModeWidgetTemporaryHighRemaining(data);
      if (this.isTemporaryRapidActive(unit) || (fanMode === 'high' && highRemaining !== undefined)) {
        return this.getModeWidgetTemporaryStatus('temporary_high', 'Temp high', highRemaining);
      }

      return undefined;
    }

    private isModeWidgetCookerActive(data: Record<string, number>, fanMode: FanProfileMode | undefined) {
      const operationMode = Math.round(data.operation_mode ?? NaN);
      return fanMode === 'cooker'
        || data.cooker_hood === COOKER_HOOD_ON
        || operationMode === OPERATION_MODE_VALUES.COOKER_HOOD;
    }

    private isModeWidgetFireplaceActive(data: Record<string, number>, fanMode: FanProfileMode | undefined) {
      const operationMode = Math.round(data.operation_mode ?? NaN);
      return fanMode === 'fireplace'
        || data.fireplace_active === 1
        || operationMode === OPERATION_MODE_VALUES.FIREPLACE;
    }

    private getModeWidgetTemporaryStatus(
      id: ModeWidgetTemporaryMode,
      label: string,
      remainingMinutes: number | undefined,
    ): ModeWidgetTemporaryStatus {
      const detail = remainingMinutes === undefined
        ? 'Temporary ventilation'
        : `${remainingMinutes} min left`;
      return { id, label, detail, remainingMinutes };
    }

    private getModeWidgetTemporaryHighRemaining(data: Record<string, number>) {
      const rapidRemaining = this.getPositiveRoundedMinutes(data.remaining_rapid_vent);
      const tempRemaining = this.getPositiveRoundedMinutes(data.remaining_temp_vent_op);
      if (rapidRemaining === undefined) return tempRemaining;
      if (tempRemaining === undefined) return rapidRemaining;
      return Math.max(rapidRemaining, tempRemaining);
    }

    private getPositiveRoundedMinutes(value: number | undefined) {
      if (value === undefined || !Number.isFinite(value) || value <= 0) return undefined;
      return Math.ceil(value);
    }

    private getModeWidgetFanModeLabel(
      fanMode: FanProfileMode | undefined,
      ventilationStopped: boolean | undefined,
    ) {
      if (ventilationStopped) return 'Stopped';
      return fanMode === undefined ? 'Unknown' : FAN_MODE_LABELS[fanMode];
    }

    private getModeWidgetFanModeDetail(
      unit: UnitState,
      fanMode: FanProfileMode | undefined,
      temporaryMode: ModeWidgetTemporaryStatus | undefined,
      ventilationStopped: boolean | undefined,
    ) {
      if (ventilationStopped) return 'Both fans off';
      if (temporaryMode) return temporaryMode.detail;
      if (!fanMode) {
        return unit.lastPollAt === undefined ? 'Waiting for first poll' : 'Waiting for mode signals';
      }
      return fanMode === 'high' ? 'High fan profile' : 'Normal fan profile';
    }

    private getModeWidgetModes(
      unit: UnitState,
      data: Record<string, number>,
      fanMode: FanProfileMode | undefined,
      status: {
        temporaryMode: ModeWidgetTemporaryStatus | undefined;
        ventilationStopped: boolean | undefined;
      },
    ): ModeWidgetModeStatus[] {
      const { temporaryMode, ventilationStopped } = status;
      const modes = [
        this.getModeWidgetFanStatus(fanMode, ventilationStopped),
        this.getModeWidgetBooleanStatus(
          'dehumidification',
          'Dehumidify',
          unit.dehumidificationActive,
          'warning',
        ),
        this.getModeWidgetFreeCoolingStatus(data, unit.freeCoolingActive),
        this.getModeWidgetBooleanStatus('heating_coil', 'Heating coil', unit.heatingCoilEnabled, 'neutral'),
      ];
      if (temporaryMode) modes.splice(1, 0, this.getModeWidgetTemporaryModeStatus(temporaryMode));
      return modes;
    }

    private getModeWidgetFanStatus(
      fanMode: FanProfileMode | undefined,
      ventilationStopped: boolean | undefined,
    ): ModeWidgetModeStatus {
      if (ventilationStopped) {
        return {
          id: 'fan_mode',
          label: 'Stopped',
          active: true,
          state: 'active',
          detail: 'Both fans off',
          tone: 'warning',
        };
      }
      return {
        id: 'fan_mode',
        label: fanMode === undefined ? 'Fan mode' : FAN_MODE_LABELS[fanMode],
        active: fanMode !== undefined,
        state: fanMode === undefined ? 'unknown' : 'active',
        detail: fanMode === undefined ? 'Unknown' : 'Active',
        tone: 'primary',
      };
    }

    private getModeWidgetTemporaryModeStatus(
      temporaryMode: ModeWidgetTemporaryStatus,
    ): ModeWidgetModeStatus {
      return {
        id: temporaryMode.id,
        label: temporaryMode.label,
        active: true,
        state: 'active',
        detail: temporaryMode.detail,
        tone: 'warning',
      };
    }

    private getModeWidgetFreeCoolingStatus(
      data: Record<string, number>,
      active: boolean | undefined,
    ): ModeWidgetModeStatus {
      const enabled = resolveBinaryFlag(data.free_cooling_enabled);
      if (enabled === false) {
        return {
          id: 'free_cooling',
          label: 'Free cooling',
          active: false,
          state: 'disabled',
          detail: 'Disabled',
          tone: 'neutral',
        };
      }

      if (enabled === undefined && active !== true) {
        return {
          id: 'free_cooling',
          label: 'Free cooling',
          active: false,
          state: 'unknown',
          detail: 'Unknown',
          tone: 'neutral',
        };
      }

      return this.getModeWidgetBooleanStatus('free_cooling', 'Free cooling', active, 'success');
    }

    private getModeWidgetBooleanStatus(
      id: string,
      label: string,
      active: boolean | undefined,
      activeTone: ModeWidgetModeStatus['tone'],
    ): ModeWidgetModeStatus {
      const state: ModeWidgetModeState = active === undefined
        ? 'unknown'
        : (active ? 'active' : 'off');
      return {
        id,
        label,
        active: active === true,
        state,
        detail: active === undefined ? 'Unknown' : (active ? 'On' : 'Off'),
        tone: active === true ? activeTone : 'neutral',
      };
    }

    private getModeWidgetReadings(
      unit: UnitState,
      data: Record<string, number>,
      fanMode: FanProfileMode | undefined,
    ) {
      const readings: ModeWidgetReading[] = [];
      this.pushModeWidgetReading(
        readings,
        'Supply fan',
        this.getModeWidgetProbeNumber(unit, SUPPLY_FAN_SPEED_PERCENT_KEY),
        '%',
      );
      this.pushModeWidgetReading(
        readings,
        'Extract fan',
        this.getModeWidgetProbeNumber(unit, EXTRACT_FAN_SPEED_PERCENT_KEY),
        '%',
      );
      this.pushModeWidgetFanSetpointReadings(unit, readings, fanMode);
      this.pushModeWidgetReading(readings, 'Target', this.getModeWidgetTargetTemperature(data, fanMode), 'degC');
      this.pushModeWidgetReading(
        readings,
        'Supply temp',
        this.getModeWidgetProbeNumber(unit, SUPPLY_TEMPERATURE_KEY),
        'degC',
      );
      this.pushModeWidgetReading(
        readings,
        'Outdoor',
        this.getModeWidgetProbeNumber(unit, OUTDOOR_TEMPERATURE_KEY),
        'degC',
      );
      this.pushModeWidgetReading(
        readings,
        'Exhaust temp',
        this.getModeWidgetProbeNumber(unit, EXHAUST_TEMPERATURE_KEY),
        'degC',
      );
      this.pushModeWidgetReading(readings, 'Extract temp', this.getModeWidgetExtractTemperature(unit), 'degC');
      this.pushModeWidgetReading(readings, 'Humidity', this.getModeWidgetProbeNumber(unit, EXTRACT_HUMIDITY_KEY), '%');
      this.pushModeWidgetReading(readings, 'Filter', this.getModeWidgetFilterLife(unit), '%');
      this.pushModeWidgetReading(readings, 'Heater', this.getModeWidgetHeatingPower(unit), 'W');
      return readings;
    }

    private pushModeWidgetFanSetpointReadings(
      unit: UnitState,
      readings: ModeWidgetReading[],
      fanMode: FanProfileMode | undefined,
    ) {
      const mode = fanMode ?? unit.currentFanSetpointMode;
      if (!mode) return;
      this.pushModeWidgetReading(
        readings,
        'Supply setpoint',
        this.getModeWidgetFanSetpoint(unit, mode, 'supply'),
        '%',
      );
      this.pushModeWidgetReading(
        readings,
        'Extract setpoint',
        this.getModeWidgetFanSetpoint(unit, mode, 'exhaust'),
        '%',
      );
    }

    private getModeWidgetFanSetpoint(
      unit: UnitState,
      mode: FanProfileMode,
      fan: FanProfileFan,
    ) {
      if (unit.currentFanSetpointMode === mode) {
        const current = unit.currentFanSetpoints[fan];
        if (current !== undefined) return current;
      }

      const objectId = FAN_PROFILE_OBJECTS[mode][fan];
      const value = this.getModeWidgetProbeNumber(unit, objectKey(objectId.type, objectId.instance));
      if (value === undefined) return undefined;
      try {
        return normalizeFanProfilePercent(value, mode, fan);
      } catch {
        return undefined;
      }
    }

    private pushModeWidgetReading(
      readings: ModeWidgetReading[],
      label: string,
      value: number | undefined,
      unit: string,
    ) {
      if (value === undefined || !Number.isFinite(value)) return;
      readings.push({ label, value: Number(value.toFixed(1)), unit });
    }

    private getModeWidgetTargetTemperature(
      data: Record<string, number>,
      fanMode: FanProfileMode | undefined,
    ) {
      const mode = this.resolveCurrentTemperatureSetpointMode(data, fanMode) ?? 'home';
      const value = data[TARGET_TEMPERATURE_DATA_KEYS[mode]];
      return value === undefined ? undefined : normalizeTargetTemperature(value);
    }

    private getModeWidgetFilterLife(unit: UnitState) {
      const filterTime = this.getModeWidgetProbeNumber(unit, FILTER_TIME_KEY);
      const filterLimit = this.getModeWidgetProbeNumber(unit, FILTER_LIMIT_KEY);
      if (filterTime === undefined || filterLimit === undefined) return undefined;
      return this.computeFilterLife({
        filter_time: filterTime,
        filter_limit: filterLimit,
      });
    }

    private getModeWidgetExtractTemperature(unit: UnitState) {
      return selectExtractTemperature(
        this.getModeWidgetProbeNumber(unit, EXTRACT_TEMPERATURE_PRIMARY_KEY),
        this.getModeWidgetProbeNumber(unit, EXTRACT_TEMPERATURE_ALT_KEY),
      );
    }

    private getModeWidgetHeatingPower(unit: UnitState) {
      const kilowatts = this.getModeWidgetProbeNumber(unit, HEATING_COIL_POWER_KEY);
      return kilowatts === undefined ? undefined : kilowatts * 1000;
    }

    private isTrackedUnit(unit: UnitState) {
      return this.units.get(unit.unitId) === unit;
    }

    private enqueueWrite<T>(unit: UnitState, operation: () => Promise<T>): Promise<T> {
      const precedingWrite = unit.writeQueue.catch(() => undefined);
      const result = precedingWrite.then(() => operation());
      unit.writeQueue = result.then(() => undefined, () => undefined);
      return result;
    }

    private getWriteTimeoutMs() {
      return this.dependencies.writeTimeoutMs ?? DEFAULT_WRITE_TIMEOUT_MS;
    }

    async writeSetpoint(unitId: string, setpoint: number) {
      const unit = this.units.get(unitId);
      if (!unit) throw new Error('Unit not found');

      const mode = this.resolveTargetTemperatureModeFromProbe(unit);
      return this.writeTemperatureSetpoint(unit, mode, setpoint);
    }

    async setTemperatureSetpoint(unitId: string, mode: TargetTemperatureMode, setpoint: number) {
      const unit = this.units.get(unitId);
      if (!unit) throw new Error('Unit not found');
      return this.writeTemperatureSetpoint(unit, mode, setpoint);
    }

    private async writeTemperatureSetpoint(
      unit: UnitState,
      mode: TargetTemperatureMode,
      setpoint: number,
    ) {
      const normalizedSetpoint = normalizeTargetTemperature(setpoint);
      const objectId = TARGET_TEMPERATURE_OBJECTS[mode];
      const probeKey = objectKey(objectId.type, objectId.instance);
      const currentValue = unit.probeValues.get(probeKey);
      const normalizedCurrentValue = currentValue !== undefined
        ? normalizeTargetTemperature(currentValue)
        : undefined;
      if (normalizedCurrentValue !== undefined && normalizedCurrentValue === normalizedSetpoint) {
        this.log(
          `[UnitRegistry] Skipping ${mode} setpoint write — already`
          + ` ${normalizedSetpoint} on ${unit.unitId}`,
        );
        return;
      }

      if (unit.transport === 'cloud') {
        await this.cloudWriteTemperatureSetpoint(unit, mode, setpoint);
        return;
      }
      const client = this.dependencies.getBacnetClient(unit.bacnetPort);
      const writeOptions = {
        maxSegments: BacnetEnums.MaxSegmentsAccepted.SEGMENTS_0,
        maxApdu: BacnetEnums.MaxApduLengthAccepted.OCTETS_1476,
        priority: DEFAULT_WRITE_PRIORITY,
      };

      this.log(
        `[UnitRegistry] Writing ${mode} setpoint ${normalizedSetpoint} to`
        + ` ${unit.unitId} (${unit.ip})`,
      );

      await this.enqueueWrite(unit, async () => new Promise<void>((resolve, reject) => {
        let handled = false;
        const tm = setTimeout(() => {
          if (!handled) {
            handled = true;
            this.error(`[UnitRegistry] Timeout writing ${mode} setpoint to ${unit.unitId}`);
            reject(new Error('Timeout'));
          }
        }, this.getWriteTimeoutMs());

        try {
          client.writeProperty(
            unit.ip,
            objectId,
            PRESENT_VALUE_ID,
            [{ type: BacnetEnums.ApplicationTags.REAL, value: normalizedSetpoint }],
            writeOptions,
            (err: any, _value: any) => {
              if (handled) return;
              handled = true;
              clearTimeout(tm);

              if (err) {
                this.error(`[UnitRegistry] Failed to write ${mode} setpoint to ${unit.unitId}:`, err);
                reject(err);
                return;
              }
              this.log(
                `[UnitRegistry] Successfully wrote ${mode} setpoint`
                + ` ${normalizedSetpoint} to ${unit.unitId}`,
              );
              resolve();
            },
          );
        } catch (e) {
          if (!handled) {
            handled = true;
            clearTimeout(tm);
            this.error(`[UnitRegistry] Sync error writing ${mode} setpoint to ${unit.unitId}:`, e);
            reject(e);
          }
        }
      }));
    }

    async setFreeCoolingEnabled(unitId: string, enabled: boolean) {
      const unit = this.units.get(unitId);
      if (!unit) throw new Error('Unit not found');

      const expectedEnabled = Boolean(enabled);
      const currentEnabled = resolveBinaryFlag(unit.probeValues.get(FREE_COOLING_ENABLED_KEY));
      if (currentEnabled === expectedEnabled) {
        this.log(
          `[UnitRegistry] Skipping free cooling enabled write — already ${expectedEnabled}`
          + ` on ${unit.unitId}`,
        );
        return;
      }

      await this.writeVerifiedBooleanSetting(unit, {
        objectId: BACNET_OBJECTS.freeCoolingEnabled,
        settingKey: FREE_COOLING_ENABLED_SETTING,
        expectedEnabled,
        label: 'free cooling enabled',
      });
    }

    async setFreeCoolingTemperatureSetpoint(unitId: string, value: number) {
      const unit = this.units.get(unitId);
      if (!unit) throw new Error('Unit not found');

      const normalizedValue = normalizeFreeCoolingTemperature(value);
      const currentValue = unit.probeValues.get(FREE_COOLING_TEMPERATURE_SETPOINT_KEY);
      const normalizedCurrentValue = currentValue !== undefined
        ? tryNormalizeValue(currentValue, normalizeFreeCoolingTemperature)
        : undefined;
      if (
        normalizedCurrentValue !== undefined
        && valuesMatch(normalizedCurrentValue, normalizedValue)
      ) {
        this.log(
          `[UnitRegistry] Skipping free cooling setpoint write — already ${normalizedValue}`
          + ` on ${unit.unitId}`,
        );
        return;
      }

      await this.writeVerifiedNumericSetting(unit, {
        objectId: BACNET_OBJECTS.freeCoolingTemperatureSetpoint,
        settingKey: FREE_COOLING_TEMPERATURE_SETPOINT_SETTING,
        expectedValue: normalizedValue,
        normalize: normalizeFreeCoolingTemperature,
        tag: BacnetEnums.ApplicationTags.REAL,
        label: 'free cooling temperature setpoint',
      });
    }

    async setFreeCoolingOutsideTemperatureLimit(unitId: string, value: number) {
      const unit = this.units.get(unitId);
      if (!unit) throw new Error('Unit not found');

      const normalizedValue = normalizeFreeCoolingTemperature(value);
      const currentValue = unit.probeValues.get(FREE_COOLING_OUTSIDE_TEMPERATURE_LIMIT_KEY);
      const normalizedCurrentValue = currentValue !== undefined
        ? tryNormalizeValue(currentValue, normalizeFreeCoolingTemperature)
        : undefined;
      if (
        normalizedCurrentValue !== undefined
        && valuesMatch(normalizedCurrentValue, normalizedValue)
      ) {
        this.log(
          `[UnitRegistry] Skipping free cooling outside limit write — already ${normalizedValue}`
          + ` on ${unit.unitId}`,
        );
        return;
      }

      await this.writeVerifiedNumericSetting(unit, {
        objectId: BACNET_OBJECTS.freeCoolingOutsideTemperatureLimit,
        settingKey: FREE_COOLING_OUTSIDE_TEMPERATURE_LIMIT_SETTING,
        expectedValue: normalizedValue,
        normalize: normalizeFreeCoolingTemperature,
        tag: BacnetEnums.ApplicationTags.REAL,
        label: 'free cooling outside temperature limit',
      });
    }

    async setFreeCoolingMinOnTimeSeconds(unitId: string, value: number) {
      const unit = this.units.get(unitId);
      if (!unit) throw new Error('Unit not found');

      const normalizedValue = normalizeFreeCoolingMinOnTimeSeconds(value);
      const currentValue = unit.probeValues.get(FREE_COOLING_MIN_ON_TIME_KEY);
      const normalizedCurrentValue = currentValue !== undefined
        ? tryNormalizeValue(currentValue, normalizeFreeCoolingMinOnTimeSeconds)
        : undefined;
      if (
        normalizedCurrentValue !== undefined
        && valuesMatch(normalizedCurrentValue, normalizedValue)
      ) {
        this.log(
          '[UnitRegistry] Skipping free cooling minimum on-time write — already'
          + ` ${normalizedValue} on ${unit.unitId}`,
        );
        return;
      }

      await this.writeVerifiedNumericSetting(
        unit,
        {
          objectId: BACNET_OBJECTS.freeCoolingMinOnTime,
          settingKey: FREE_COOLING_MIN_ON_TIME_SECONDS_SETTING,
          expectedValue: normalizedValue,
          normalize: normalizeFreeCoolingMinOnTimeSeconds,
          tag: BacnetEnums.ApplicationTags.UNSIGNED_INTEGER,
          label: 'free cooling minimum on-time',
        },
      );
    }

    async setFreeCoolingDtStart(unitId: string, value: number) {
      await this.setAnalogSetting(unitId, FREE_COOLING_DT_POINTS.start, value);
    }

    async setFreeCoolingDtStop(unitId: string, value: number) {
      await this.setAnalogSetting(unitId, FREE_COOLING_DT_POINTS.stop, value);
    }

    async setDeicingEnabled(unitId: string, enabled: boolean) {
      const unit = this.units.get(unitId);
      if (!unit) throw new Error('Unit not found');

      const expectedEnabled = Boolean(enabled);
      const currentEnabled = resolveBinaryFlag(unit.probeValues.get(DEICING_ENABLED_KEY));
      if (currentEnabled === expectedEnabled) {
        this.log(
          `[UnitRegistry] Skipping de-icing enabled write — already ${expectedEnabled}`
          + ` on ${unit.unitId}`,
        );
        return;
      }

      await this.writeVerifiedBooleanSetting(unit, {
        objectId: BACNET_OBJECTS.deicingEnabled,
        settingKey: DEICING_ENABLED_SETTING,
        expectedEnabled,
        label: 'de-icing enabled',
        writeGroup: DEICING_WRITE_GROUP,
      });
    }

    async setDeicingRotorSpeedPercent(unitId: string, value: number) {
      await this.setAnalogSetting(unitId, DEICING_PERCENT_POINTS.rotorSpeed, value);
    }

    async setDeicingSupplyFanPercent(unitId: string, value: number) {
      await this.setAnalogSetting(unitId, DEICING_PERCENT_POINTS.supplyFan, value);
    }

    async setDeicingExhaustFanPercent(unitId: string, value: number) {
      await this.setAnalogSetting(unitId, DEICING_PERCENT_POINTS.exhaustFan, value);
    }

    private async setAnalogSetting(unitId: string, point: AnalogSettingPoint, value: number) {
      const unit = this.units.get(unitId);
      if (!unit) throw new Error('Unit not found');

      const normalizedValue = point.normalize(value);
      const currentValue = unit.probeValues.get(objectIdKey(point.objectId));
      const normalizedCurrentValue = currentValue !== undefined
        ? tryNormalizeValue(currentValue, point.normalize)
        : undefined;
      if (
        normalizedCurrentValue !== undefined
        && valuesMatch(normalizedCurrentValue, normalizedValue)
      ) {
        this.log(
          `[UnitRegistry] Skipping ${point.label} write — already ${normalizedValue}`
          + ` on ${unit.unitId}`,
        );
        return;
      }

      await this.writeVerifiedNumericSetting(unit, {
        objectId: point.objectId,
        settingKey: point.settingKey,
        expectedValue: normalizedValue,
        normalize: point.normalize,
        // Every AnalogSettingPoint is an ANALOG_VALUE object.
        tag: BacnetEnums.ApplicationTags.REAL,
        label: point.label,
        writeGroup: point.writeGroup,
      });
    }

    private async writeVerifiedBooleanSetting(
      unit: UnitState,
      config: {
        objectId: { type: number; instance: number };
        settingKey: string;
        expectedEnabled: boolean;
        label: string;
        writeGroup?: string;
      },
    ) {
      const {
        objectId, settingKey, expectedEnabled, label, writeGroup = FREE_COOLING_WRITE_GROUP,
      } = config;
      if (unit.transport === 'cloud') {
        await this.cloudWriteAndVerifyBooleanSetting(unit, config);
        return;
      }

      const writeOptions: WriteOptions = {
        maxSegments: BacnetEnums.MaxSegmentsAccepted.SEGMENTS_0,
        maxApdu: BacnetEnums.MaxApduLengthAccepted.OCTETS_1476,
        priority: DEFAULT_WRITE_PRIORITY,
      };

      await this.enqueueWrite(unit, async () => {
        const context: FanModeWriteContext = {
          unit,
          mode: `${writeGroup}:${settingKey}`,
          writeOptions,
          client: this.dependencies.getBacnetClient(unit.bacnetPort),
          ventilationModeKey: VENTILATION_MODE_KEY,
          comfortButtonKey: COMFORT_BUTTON_KEY,
        };

        const writeOk = await this.writeUpdate(context, {
          objectId,
          tag: BacnetEnums.ApplicationTags.ENUMERATED,
          value: expectedEnabled ? 1 : 0,
          priority: DEFAULT_WRITE_PRIORITY,
        });
        if (!writeOk) throw new Error(`Failed to write ${label}`);

        const verifiedValue = await this.readPresentValue(context.client, unit, objectId);
        unit.probeValues.set(objectKey(objectId.type, objectId.instance), verifiedValue);
        const verifiedEnabled = resolveBinaryFlag(verifiedValue);
        if (verifiedEnabled !== expectedEnabled) {
          throw new Error(
            `Failed to verify ${label}: expected ${expectedEnabled}, got ${String(verifiedEnabled)}`,
          );
        }

        await this.syncSettingAfterWrite(unit, settingKey, verifiedEnabled);
      });
    }

    private async writeVerifiedNumericSetting(
      unit: UnitState,
      config: {
        objectId: { type: number; instance: number };
        settingKey: string;
        expectedValue: number;
        normalize: (value: unknown) => number;
        tag: number;
        label: string;
        writeGroup?: string;
      },
    ) {
      const {
        objectId, settingKey, expectedValue, normalize, tag, label, writeGroup = FREE_COOLING_WRITE_GROUP,
      } = config;
      if (unit.transport === 'cloud') {
        await this.cloudWriteAndVerifyNumericSetting(unit, config);
        return;
      }

      const writeOptions: WriteOptions = {
        maxSegments: BacnetEnums.MaxSegmentsAccepted.SEGMENTS_0,
        maxApdu: BacnetEnums.MaxApduLengthAccepted.OCTETS_1476,
        priority: DEFAULT_WRITE_PRIORITY,
      };

      await this.enqueueWrite(unit, async () => {
        const context: FanModeWriteContext = {
          unit,
          mode: `${writeGroup}:${settingKey}`,
          writeOptions,
          client: this.dependencies.getBacnetClient(unit.bacnetPort),
          ventilationModeKey: VENTILATION_MODE_KEY,
          comfortButtonKey: COMFORT_BUTTON_KEY,
        };

        const writeOk = await this.writeUpdate(context, {
          objectId,
          tag,
          value: expectedValue,
          priority: DEFAULT_WRITE_PRIORITY,
        });
        if (!writeOk) throw new Error(`Failed to write ${label}`);

        const verifiedValue = await this.readPresentValue(context.client, unit, objectId);
        unit.probeValues.set(objectKey(objectId.type, objectId.instance), verifiedValue);
        const normalizedVerifiedValue = normalize(verifiedValue);
        if (!valuesMatch(normalizedVerifiedValue, expectedValue)) {
          throw new Error(
            `Failed to verify ${label}: expected ${expectedValue}, got ${normalizedVerifiedValue}`,
          );
        }

        await this.syncSettingAfterWrite(unit, settingKey, normalizedVerifiedValue);
      });
    }

    private async cloudWriteAndVerifyBooleanSetting(
      unit: UnitState,
      config: {
        objectId: { type: number; instance: number };
        settingKey: string;
        expectedEnabled: boolean;
        label: string;
      },
    ) {
      const {
        objectId, settingKey, expectedEnabled, label,
      } = config;
      const success = await this.cloudWriteDatapoint(unit, objectId, expectedEnabled ? 1 : 0);
      if (!success) throw new Error(`Failed to write ${label} via cloud`);

      await this.cloudPollUnit(unit);

      const verifiedEnabled = await this.cloudReadBooleanWithRetry(
        unit,
        {
          objectId,
          resolve: resolveBinaryFlag,
          expectedValue: expectedEnabled,
          label,
        },
      );
      if (verifiedEnabled !== expectedEnabled) {
        throw new Error(
          `Failed to verify ${label} via cloud: expected ${expectedEnabled}, got ${String(verifiedEnabled)}`,
        );
      }

      await this.syncSettingAfterWrite(unit, settingKey, verifiedEnabled);
    }

    private async cloudWriteAndVerifyNumericSetting(
      unit: UnitState,
      config: {
        objectId: { type: number; instance: number };
        settingKey: string;
        expectedValue: number;
        normalize: (value: unknown) => number;
        label: string;
      },
    ) {
      const {
        objectId, settingKey, expectedValue, normalize, label,
      } = config;
      const success = await this.cloudWriteDatapoint(unit, objectId, expectedValue);
      if (!success) throw new Error(`Failed to write ${label} via cloud`);

      await this.cloudPollUnit(unit);

      const normalizedVerifiedValue = await this.cloudReadNumericWithRetry(
        unit,
        {
          objectId,
          normalize,
          expectedValue,
          label,
        },
      );
      if (normalizedVerifiedValue === undefined) {
        throw new Error(`Failed to verify ${label} via cloud: no value returned`);
      }
      if (!valuesMatch(normalizedVerifiedValue, expectedValue)) {
        throw new Error(
          `Failed to verify ${label} via cloud: expected ${expectedValue}, got ${normalizedVerifiedValue}`,
        );
      }

      await this.syncSettingAfterWrite(unit, settingKey, normalizedVerifiedValue);
    }

    private async cloudReadDatapointValue(
      unit: UnitState,
      objectId: { type: number; instance: number },
    ): Promise<number | undefined> {
      if (!unit.cloud) return undefined;
      const { plantId, client } = unit.cloud;
      const path = bacnetObjectToCloudPath(objectId.type, objectId.instance);
      const values = await client.readDatapoints(plantId, [path]);
      const fullPath = `${plantId}${path}`;
      const entry = values[fullPath] ?? values[path];
      const value = entry?.value?.value;
      if (typeof value !== 'number' || Number.isNaN(value)) return undefined;
      unit.probeValues.set(objectKey(objectId.type, objectId.instance), value);
      return value;
    }

    private async cloudReadBooleanWithRetry(
      unit: UnitState,
      config: {
        objectId: { type: number; instance: number };
        resolve: (value: number | undefined) => boolean | undefined;
        expectedValue: boolean;
        label: string;
      },
    ): Promise<boolean | undefined> {
      const {
        objectId, resolve, expectedValue, label,
      } = config;
      let resolvedValue = resolve(unit.probeValues.get(objectKey(objectId.type, objectId.instance)));
      for (let attempt = 1; attempt <= CLOUD_VERIFY_MAX_ATTEMPTS; attempt++) {
        if (resolvedValue === expectedValue) return resolvedValue;
        if (attempt > 1) {
          this.log(
            `[UnitRegistry] Cloud verify retry ${attempt}/${CLOUD_VERIFY_MAX_ATTEMPTS}`
            + ` for ${label} on ${unit.unitId}`,
          );
          await new Promise((resolveDelay) => setTimeout(resolveDelay, CLOUD_VERIFY_RETRY_DELAY_MS));
        }
        const directValue = await this.cloudReadDatapointValue(unit, objectId);
        resolvedValue = resolve(directValue);
      }
      return resolvedValue;
    }

    private async cloudReadNumericWithRetry(
      unit: UnitState,
      config: {
        objectId: { type: number; instance: number };
        normalize: (value: unknown) => number;
        expectedValue: number;
        label: string;
        requireFreshRead?: boolean;
      },
    ): Promise<number | undefined> {
      const {
        objectId, normalize, expectedValue, label,
      } = config;
      let cachedValue = config.requireFreshRead
        ? undefined
        : unit.probeValues.get(objectKey(objectId.type, objectId.instance));
      let normalizedVerifiedValue = (
        cachedValue === undefined || !Number.isFinite(cachedValue)
          ? undefined
          : normalize(cachedValue)
      );
      for (let attempt = 1; attempt <= CLOUD_VERIFY_MAX_ATTEMPTS; attempt++) {
        if (
          normalizedVerifiedValue !== undefined
          && valuesMatch(normalizedVerifiedValue, expectedValue)
        ) {
          return normalizedVerifiedValue;
        }
        if (attempt > 1) {
          this.log(
            `[UnitRegistry] Cloud verify retry ${attempt}/${CLOUD_VERIFY_MAX_ATTEMPTS}`
            + ` for ${label} on ${unit.unitId}`,
          );
          await new Promise((resolveDelay) => setTimeout(resolveDelay, CLOUD_VERIFY_RETRY_DELAY_MS));
        }
        cachedValue = await this.cloudReadDatapointValue(unit, objectId);
        normalizedVerifiedValue = (
          cachedValue === undefined || !Number.isFinite(cachedValue)
            ? undefined
            : normalize(cachedValue)
        );
      }
      return normalizedVerifiedValue;
    }

    private async syncSettingAfterWrite(
      unit: UnitState,
      settingKey: string,
      verifiedValue: boolean | number,
    ) {
      const updates = Array.from(unit.devices).map((device) => this.updateDeviceSettings(device, {
        [settingKey]: verifiedValue,
      }));
      await Promise.allSettled(updates);
      this.pollUnit(unit.unitId);
    }

    private resolveTargetTemperatureModeFromProbe(unit: UnitState): TargetTemperatureMode {
      const data: Record<string, number> = {};
      for (const [probeKey, dataKey] of TARGET_TEMPERATURE_MODE_PROBE_KEY_MAP) {
        const value = unit.probeValues.get(probeKey);
        if (value !== undefined) data[dataKey] = value;
      }

      const mode = this.resolveFanModeFromSignals(data);
      return this.resolveCurrentTemperatureSetpointMode(data, mode) ?? 'home';
    }

    async resetFilterTimer(unitId: string) {
      this.log(`[UnitRegistry] Resetting filter timer for ${unitId}`);
      const unit = this.units.get(unitId);
      if (!unit) throw new Error('Unit not found');
      if (unit.transport === 'cloud') return this.cloudResetFilterTimer(unit);

      const writeOptions: WriteOptions = {
        maxSegments: BacnetEnums.MaxSegmentsAccepted.SEGMENTS_0,
        maxApdu: BacnetEnums.MaxApduLengthAccepted.OCTETS_1476,
        priority: DEFAULT_WRITE_PRIORITY,
      };

      return this.enqueueWrite(unit, async () => {
        const context: FanModeWriteContext = {
          unit,
          mode: 'filter_reset',
          writeOptions,
          client: this.dependencies.getBacnetClient(unit.bacnetPort),
          ventilationModeKey: VENTILATION_MODE_KEY,
          comfortButtonKey: COMFORT_BUTTON_KEY,
        };

        // Follow observed Flexit GO behavior first: AV:285 <- 0 with priority 16.
        const flexitGoCompatibleReset = await this.writeUpdate(context, {
          objectId: BACNET_OBJECTS.filterOperatingTime,
          tag: BacnetEnums.ApplicationTags.REAL,
          value: 0,
          priority: FLEXIT_GO_WRITE_PRIORITY,
        });
        if (flexitGoCompatibleReset) {
          this.log(`[UnitRegistry] Filter timer reset by writing 0 to AV:285 for ${unitId}`);
          this.pollUnit(unitId);
          return;
        }

        throw new Error('Failed to reset filter timer via AV:285');
      });
    }

    async setFilterChangeInterval(unitId: string, requestedHours: number) {
      this.log(`[UnitRegistry] Setting filter change interval to ${requestedHours}h for ${unitId}`);
      const unit = this.units.get(unitId);
      if (!unit) throw new Error('Unit not found');
      if (unit.transport === 'cloud') return this.cloudSetFilterChangeInterval(unit, requestedHours);

      const intervalHours = this.normalizeFilterChangeIntervalHours(requestedHours);
      const writeOptions: WriteOptions = {
        maxSegments: BacnetEnums.MaxSegmentsAccepted.SEGMENTS_0,
        maxApdu: BacnetEnums.MaxApduLengthAccepted.OCTETS_1476,
        priority: DEFAULT_WRITE_PRIORITY,
      };

      return this.enqueueWrite(unit, async () => {
        const context: FanModeWriteContext = {
          unit,
          mode: 'filter_interval',
          writeOptions,
          client: this.dependencies.getBacnetClient(unit.bacnetPort),
          ventilationModeKey: VENTILATION_MODE_KEY,
          comfortButtonKey: COMFORT_BUTTON_KEY,
        };

        const writeOk = await this.writeUpdate(context, {
          objectId: FILTER_LIMIT_OBJECT,
          tag: BacnetEnums.ApplicationTags.REAL,
          value: intervalHours,
          priority: FLEXIT_GO_WRITE_PRIORITY,
        });
        if (!writeOk) throw new Error('Failed to write filter change interval via AV:286');

        const verifiedValue = await this.readPresentValue(context.client, unit, FILTER_LIMIT_OBJECT);
        const verifiedHours = this.normalizeFilterChangeIntervalHours(verifiedValue);

        this.log(`[UnitRegistry] Verified filter change interval ${verifiedHours}h for ${unitId}`);
        const verifiedMonths = filterIntervalHoursToMonths(
          verifiedHours,
          (message) => this.log(message),
        );
        for (const device of unit.devices) {
          this.updateDeviceSettings(device, {
            [FILTER_CHANGE_INTERVAL_MONTHS_SETTING]: verifiedMonths,
            [FILTER_CHANGE_INTERVAL_HOURS_LEGACY_SETTING]: verifiedHours,
          }).catch((err) => {
            this.log(`[UnitRegistry] Failed to sync filter settings for ${unitId}:`, err);
          });
        }

        this.pollUnit(unitId);
      });
    }

    async setFireplaceVentilationDuration(unitId: string, requestedMinutes: number) {
      this.log(`[UnitRegistry] Setting fireplace duration to ${requestedMinutes} min for ${unitId}`);
      const unit = this.units.get(unitId);
      if (!unit) throw new Error('Unit not found');
      if (unit.transport === 'cloud') {
        return this.enqueueWrite(unit, () => this.cloudSetFireplaceVentilationDuration(unit, requestedMinutes));
      }

      const durationMinutes = normalizeFireplaceDurationMinutes(requestedMinutes);
      const writeOptions: WriteOptions = {
        maxSegments: BacnetEnums.MaxSegmentsAccepted.SEGMENTS_0,
        maxApdu: BacnetEnums.MaxApduLengthAccepted.OCTETS_1476,
        priority: DEFAULT_WRITE_PRIORITY,
      };

      return this.enqueueWrite(unit, async () => {
        const context: FanModeWriteContext = {
          unit,
          mode: 'fireplace_duration',
          writeOptions,
          client: this.dependencies.getBacnetClient(unit.bacnetPort),
          ventilationModeKey: VENTILATION_MODE_KEY,
          comfortButtonKey: COMFORT_BUTTON_KEY,
        };

        const writeOk = await this.writeUpdate(context, {
          objectId: BACNET_OBJECTS.fireplaceVentilationRuntime,
          tag: BacnetEnums.ApplicationTags.UNSIGNED_INTEGER,
          value: durationMinutes,
          priority: DEFAULT_WRITE_PRIORITY,
        });
        if (!writeOk) throw new Error('Failed to write fireplace duration via PIV:270');

        const verifiedValue = await this.readPresentValue(
          context.client,
          unit,
          BACNET_OBJECTS.fireplaceVentilationRuntime,
        );
        const verifiedMinutes = normalizeFireplaceDurationMinutes(verifiedValue);

        this.log(`[UnitRegistry] Verified fireplace duration ${verifiedMinutes} minutes for ${unitId}`);
        for (const device of unit.devices) {
          this.updateDeviceSettings(device, {
            [FIREPLACE_DURATION_SETTING]: verifiedMinutes,
          }).catch((err) => {
            this.log(`[UnitRegistry] Failed to sync fireplace duration setting for ${unitId}:`, err);
          });
        }

        this.pollUnit(unitId);
      });
    }

    async setRapidVentilationDuration(unitId: string, requestedMinutes: number) {
      this.log(`[UnitRegistry] Setting high duration to ${requestedMinutes} min for ${unitId}`);
      const unit = this.units.get(unitId);
      if (!unit) throw new Error('Unit not found');
      if (unit.transport === 'cloud') return this.cloudSetRapidVentilationDuration(unit, requestedMinutes);

      const durationMinutes = normalizeHighDurationMinutes(requestedMinutes);
      const writeOptions: WriteOptions = {
        maxSegments: BacnetEnums.MaxSegmentsAccepted.SEGMENTS_0,
        maxApdu: BacnetEnums.MaxApduLengthAccepted.OCTETS_1476,
        priority: DEFAULT_WRITE_PRIORITY,
      };

      return this.enqueueWrite(unit, async () => {
        const context: FanModeWriteContext = {
          unit,
          mode: 'high_duration',
          writeOptions,
          client: this.dependencies.getBacnetClient(unit.bacnetPort),
          ventilationModeKey: VENTILATION_MODE_KEY,
          comfortButtonKey: COMFORT_BUTTON_KEY,
        };

        const writeOk = await this.writeUpdate(context, {
          objectId: BACNET_OBJECTS.rapidVentilationRuntime,
          tag: BacnetEnums.ApplicationTags.UNSIGNED_INTEGER,
          value: durationMinutes,
          priority: DEFAULT_WRITE_PRIORITY,
        });
        if (!writeOk) throw new Error('Failed to write high duration via PIV:293');

        const verifiedValue = await this.readPresentValue(
          context.client,
          unit,
          BACNET_OBJECTS.rapidVentilationRuntime,
        );
        const verifiedMinutes = normalizeHighDurationMinutes(verifiedValue);

        this.log(`[UnitRegistry] Verified high duration ${verifiedMinutes} minutes for ${unitId}`);
        for (const device of unit.devices) {
          this.updateDeviceSettings(device, {
            [HIGH_DURATION_SETTING]: verifiedMinutes,
          }).catch((err) => {
            this.log(`[UnitRegistry] Failed to sync high duration setting for ${unitId}:`, err);
          });
        }

        this.pollUnit(unitId);
      });
    }

    async activateTemporaryHigh(unitId: string) {
      this.log(`[UnitRegistry] Activating temporary high for ${unitId}`);
      const unit = this.units.get(unitId);
      if (!unit) throw new Error('Unit not found');
      if (unit.transport === 'cloud') return this.enqueueWrite(unit, () => this.cloudActivateTemporaryHigh(unit));

      const writeOptions: WriteOptions = {
        maxSegments: BacnetEnums.MaxSegmentsAccepted.SEGMENTS_0,
        maxApdu: BacnetEnums.MaxApduLengthAccepted.OCTETS_1476,
        priority: DEFAULT_WRITE_PRIORITY,
      };

      return this.enqueueWrite(unit, async () => {
        if (this.isTemporaryRapidActive(unit)) {
          this.log(`[UnitRegistry] Temporary high already active for ${unitId}, skipping trigger.`);
          return;
        }

        const context: FanModeWriteContext = {
          unit,
          mode: 'high',
          writeOptions,
          client: this.dependencies.getBacnetClient(unit.bacnetPort),
          ventilationModeKey: VENTILATION_MODE_KEY,
          comfortButtonKey: COMFORT_BUTTON_KEY,
        };

        // A stopped unit ignores the boost trigger, so leave STOP first.
        if (this.isVentilationStopped(unit)) {
          this.log(`[UnitRegistry] Leaving STOP before temporary high for ${unitId}`);
          await this.writeVentMode(context, VENTILATION_MODE_VALUES.HOME);
        }

        await this.writeRapidTrigger(context, TRIGGER_VALUE);
        this.pollUnit(unitId);
      });
    }

    private isTemporaryRapidActive(unit: UnitState) {
      const rapidActive = (unit.probeValues.get(RAPID_ACTIVE_KEY) ?? 0) === 1;
      const operationMode = Math.round(unit.probeValues.get(OPERATION_MODE_KEY) ?? NaN);
      return rapidActive || operationMode === OPERATION_MODE_VALUES.TEMPORARY_HIGH;
    }

    async setFanProfileModes(unitId: string, updates: FanProfileUpdate[]) {
      const unit = this.units.get(unitId);
      if (!unit) throw new FanProfileError('The ventilation unit is unavailable. Please try again.');
      const requested = updates.map(({ mode, supply, exhaust }) => ({
        mode,
        supply: normalizeFanProfilePercent(supply, mode, 'supply'),
        exhaust: normalizeFanProfilePercent(exhaust, mode, 'exhaust'),
      }));
      if (requested.length === 0) return;
      const values = await this.readFanProfilePresentValues(unit, requested.map(({ mode }) => mode));
      const pending = requested.map((target) => {
        const read = (fan: FanProfileFan) => {
          const object = FAN_PROFILE_OBJECTS[target.mode][fan];
          const value = values.get(objectKey(object.type, object.instance));
          if (value === undefined || !Number.isFinite(value)) {
            throw new FanProfileError(`Cannot read the ${FAN_MODE_LABELS[target.mode]} ${fan} setting. Try again.`);
          }
          return value;
        };
        return { target, current: { supply: read('supply'), exhaust: read('exhaust') } };
      });
      for (const decrease of [true, false]) {
        const order = decrease ? FAN_PROFILE_SAVE_ORDER : [...FAN_PROFILE_SAVE_ORDER].reverse();
        pending.sort((a, b) => order.indexOf(a.target.mode) - order.indexOf(b.target.mode));
        for (const change of pending) {
          const { target, current } = change;
          const next = decrease ? {
            supply: Math.min(current.supply, target.supply),
            exhaust: Math.min(current.exhaust, target.exhaust),
          } : target;
          if (valuesMatch(current.supply, next.supply) && valuesMatch(current.exhaust, next.exhaust)) continue;
          await this.writeFanProfileMode(unit, {
            mode: target.mode, supply: next.supply, exhaust: next.exhaust,
          });
          change.current = { supply: next.supply, exhaust: next.exhaust };
        }
      }
    }

    private async readFanProfilePresentValues(unit: UnitState, modes: FanProfileMode[]) {
      const objects = modes.flatMap((mode) => Object.values(FAN_PROFILE_OBJECTS[mode]));
      if (unit.transport !== 'cloud') {
        return this.readPresentValues(this.dependencies.getBacnetClient(unit.bacnetPort), unit, objects);
      }
      if (!unit.cloud) throw new FanProfileError('The Flexit cloud connection is unavailable. Please try again.');
      return this.readCloudPresentValues(unit, objects);
    }

    private async readCloudPresentValues(
      unit: UnitState,
      objects: Array<{ type: number; instance: number }>,
      allowUnsupported = false,
    ) {
      if (!unit.cloud) return new Map<string, number>();
      const { client, plantId } = unit.cloud;
      const paths = objects.map(({ type, instance }) => bacnetObjectToCloudPath(type, instance));
      const values = new Map<string, number>();
      const supportedPaths = allowUnsupported
        ? paths.filter((path) => !unit.unsupportedCloudPollPaths.has(path))
        : paths;
      if (supportedPaths.length === 0) return values;
      const response = allowUnsupported
        ? await this.readCloudPollDatapoints(unit, plantId, supportedPaths)
        : await client.readDatapoints(plantId, supportedPaths);
      objects.forEach((object, index) => {
        const path = paths[index];
        if (allowUnsupported && unit.unsupportedCloudPollPaths.has(path)) return;
        const value = (response[`${plantId}${path}`] ?? response[path])?.value?.value;
        if (typeof value === 'number' && Number.isFinite(value)) {
          values.set(objectKey(object.type, object.instance), value);
        }
      });
      return values;
    }

    async setFanProfileMode(
      unitId: string,
      mode: FanProfileMode,
      requestedSupplyPercent: number,
      requestedExhaustPercent: number,
    ) {
      if (!isFanProfileMode(mode)) throw new Error(`Unsupported fan profile mode '${mode}'`);
      const unit = this.units.get(unitId);
      if (!unit) throw new Error('Unit not found');
      return this.writeFanProfileMode(unit, {
        mode,
        supply: normalizeFanProfilePercent(requestedSupplyPercent, mode, 'supply'),
        exhaust: normalizeFanProfilePercent(requestedExhaustPercent, mode, 'exhaust'),
      });
    }

    private async writeFanProfileMode(unit: UnitState, profile: FanProfileUpdate) {
      const { mode, supply: supplyPercent, exhaust: exhaustPercent } = profile;
      const { unitId } = unit;
      this.log(
        `[UnitRegistry] Setting ${mode} fan profile`
        + ` supply=${supplyPercent}% exhaust=${exhaustPercent}% for ${unitId}`,
      );
      if (unit.transport === 'cloud') {
        return this.cloudSetFanProfileMode(unit, mode, supplyPercent, exhaustPercent);
      }

      const writeOptions: WriteOptions = {
        maxSegments: BacnetEnums.MaxSegmentsAccepted.SEGMENTS_0,
        maxApdu: BacnetEnums.MaxApduLengthAccepted.OCTETS_1476,
        priority: DEFAULT_WRITE_PRIORITY,
      };

      return this.enqueueWrite(unit, async () => {
        const context: FanModeWriteContext = {
          unit,
          mode: `fan_profile:${mode}`,
          writeOptions,
          client: this.dependencies.getBacnetClient(unit.bacnetPort),
          ventilationModeKey: VENTILATION_MODE_KEY,
          comfortButtonKey: COMFORT_BUTTON_KEY,
        };
        const objects = FAN_PROFILE_OBJECTS[mode];

        const supplyWriteOk = await this.writeUpdate(context, {
          objectId: objects.supply,
          tag: BacnetEnums.ApplicationTags.REAL,
          value: supplyPercent,
          priority: FLEXIT_GO_WRITE_PRIORITY,
        });
        if (!supplyWriteOk) throw new Error(`Failed to write supply fan profile for ${mode}`);

        const exhaustWriteOk = await this.writeUpdate(context, {
          objectId: objects.exhaust,
          tag: BacnetEnums.ApplicationTags.REAL,
          value: exhaustPercent,
          priority: FLEXIT_GO_WRITE_PRIORITY,
        });
        if (!exhaustWriteOk) throw new Error(`Failed to write exhaust fan profile for ${mode}`);

        const verifiedValues = await this.readPresentValues(
          context.client,
          unit,
          [objects.supply, objects.exhaust],
        );
        const verifiedSupply = readFanProfilePercent(
          verifiedValues.get(objectKey(objects.supply.type, objects.supply.instance)),
          mode,
          'supply',
        );
        const verifiedExhaust = readFanProfilePercent(
          verifiedValues.get(objectKey(objects.exhaust.type, objects.exhaust.instance)),
          mode,
          'exhaust',
        );
        await this.assertFanProfileApplied(unit, mode, {
          supply: supplyPercent, exhaust: exhaustPercent,
        }, {
          supply: verifiedSupply, exhaust: verifiedExhaust,
        });
        this.log(
          `[UnitRegistry] Verified ${mode} fan profile`
          + ` supply=${verifiedSupply}% exhaust=${verifiedExhaust}% for ${unitId}`,
        );

        await this.syncFanProfileSettingsAfterWrite(unit, mode, { supply: verifiedSupply, exhaust: verifiedExhaust });

        this.pollUnit(unitId);
      });
    }

    private async syncFanProfileSettingsAfterWrite(
      unit: UnitState,
      mode: FanProfileMode,
      actual: Record<FanProfileFan, number>,
    ) {
      const settings: Record<string, number> = {};
      for (const fan of ['supply', 'exhaust'] as const) {
        const value = actual[fan];
        if (value >= MIN_FAN_PROFILE_PERCENT && value <= MAX_FAN_PROFILE_PERCENT) {
          settings[FAN_PROFILE_SETTING_KEYS[mode][fan]] = Math.round(value);
        }
      }
      if (Object.keys(settings).length === 0) return;
      for (const device of unit.devices) {
        await this.updateDeviceSettings(device, settings).catch((error) => {
          this.log(`[UnitRegistry] Failed to sync ${mode} fan settings for ${unit.unitId}:`, error);
        });
      }
    }

    private async assertFanProfileApplied(
      unit: UnitState,
      mode: FanProfileMode,
      requested: Record<FanProfileFan, number>,
      actual: Record<FanProfileFan, number>,
    ) {
      if (valuesMatch(requested.supply, actual.supply) && valuesMatch(requested.exhaust, actual.exhaust)) return;
      this.pollUnit(unit.unitId);
      const ranges = await Promise.all((['supply', 'exhaust'] as const).map((fan) => (
        this.describeFanProfileRange(unit, mode, fan)
      )));
      const limits = ranges.filter(Boolean).join('; ');
      const belowAway = mode === 'home' && (['supply', 'exhaust'] as const).some((fan) => {
        const away = FAN_PROFILE_OBJECTS.away[fan];
        const value = unit.probeValues.get(objectKey(away.type, away.instance));
        return typeof value === 'number' && requested[fan] < value;
      });
      const hint = belowAway
        ? 'To lower Home further, try lowering Away first.'
        : 'Check the mode settings in Flexit GO before retrying.';
      throw new FanProfileError(
        `${FAN_MODE_LABELS[mode]} fan speeds weren't fully saved.`
        + (limits ? ` Allowed now: ${limits}.` : '')
        + ` Current: supply ${actual.supply}%; exhaust ${actual.exhaust}%. ${hint}`,
      );
    }

    private async describeFanProfileRange(unit: UnitState, mode: FanProfileMode, fan: FanProfileFan): Promise<string> {
      if (unit.transport === 'cloud') return '';
      const objectId = FAN_PROFILE_OBJECTS[mode][fan];
      const client = this.dependencies.getBacnetClient(unit.bacnetPort);
      return new Promise<string>((resolve) => {
        const timeout = setTimeout(() => resolve(''), this.getWriteTimeoutMs());
        const finish = (description: string) => {
          clearTimeout(timeout);
          resolve(description);
        };
        try {
          client.readPropertyMultiple(unit.ip, [{
            objectId,
            properties: [{ id: FAN_PROFILE_RANGE_MIN_PROPERTY }, { id: FAN_PROFILE_RANGE_MAX_PROPERTY }],
          }], (error: unknown, response: any) => {
            if (error) return finish('');
            const objects = Array.isArray(response) ? response : response?.values;
            const object = Array.isArray(objects) ? objects.find((entry: any) => (
              entry?.objectId?.type === objectId.type && entry?.objectId?.instance === objectId.instance
            )) : undefined;
            const properties = Array.isArray(object?.values) ? object.values : [];
            const minProperty = properties.find((entry: any) => entry?.id === FAN_PROFILE_RANGE_MIN_PROPERTY);
            const maxProperty = properties.find((entry: any) => entry?.id === FAN_PROFILE_RANGE_MAX_PROPERTY);
            const min = minProperty?.value?.[0]?.value;
            const max = maxProperty?.value?.[0]?.value;
            if (typeof min !== 'number' || typeof max !== 'number' || !Number.isFinite(min)
              || !Number.isFinite(max) || min > max) return finish('');
            finish(`${fan} ${min}–${max}%`);
          });
        } catch {
          finish('');
        }
      });
    }

    private pollUnit(unitId: string, fromInterval = false) {
      const unit = this.units.get(unitId);
      if (!unit) return;
      if (unit.transport === 'cloud') {
        this.cloudPollUnit(unit).catch((err) => {
          this.log(`[UnitRegistry] Cloud poll failed for ${unitId}:`, err);
        });
        return;
      }
      if (unit.pollInFlight) {
        if (!fromInterval) return;
        // Previous interval poll never responded — likely a lost UDP packet.
        // Abandon it and count a failure; the new poll starts immediately.
        unit.pollGeneration++;
        unit.pollInFlight = false;
        this.handlePollFailure(unit);
      }
      this.pollAttempt(unit);
    }

    private pollAttempt(unit: UnitState) {
      if (!this.isTrackedUnit(unit)) return;

      const client = this.dependencies.getBacnetClient(unit.bacnetPort);
      const generation = ++unit.pollGeneration;
      unit.pollInFlight = true;
      try {
        client.readPropertyMultiple(unit.ip, POLL_REQUEST, (err: any, value: any) => {
          if (unit.pollGeneration !== generation) return;
          if (!this.isTrackedUnit(unit)) {
            unit.pollInFlight = false;
            return;
          }
          unit.pollInFlight = false;
          if (err) {
            this.log(`[UnitRegistry] Poll failed for ${unit.unitId}:`, err);
            this.handlePollFailure(unit);
            return;
          }
          this.handlePollResponse(unit, value);
        });
      } catch (error) {
        if (unit.pollGeneration !== generation) return;
        unit.pollInFlight = false;
        this.error(`[UnitRegistry] Synchronous internal error checking ${unit.unitId}:`, error);
        this.handlePollFailure(unit);
      }
    }

    private handlePollResponse(unit: UnitState, value: any) {
      if (!value?.values) {
        this.error(`[UnitRegistry] Poll response missing values for ${unit.unitId}:`, value);
        this.handlePollFailure(unit);
        return;
      }
      try {
        this.handlePollSuccess(unit);
        unit.lastPollAt = Date.now();
        const data = this.parsePollValues(unit, value.values, unit.lastPollAt);
        this.distributeData(unit, data);
      } catch (e) {
        this.error(`[UnitRegistry] Parse error for ${unit.unitId}:`, e);
      }
    }

    private parsePollValues(unit: UnitState, values: any[], pollTime: number): Record<string, number> {
      const target: PollParseTarget = { data: {} };
      for (const obj of values) {
        const objectId = obj?.objectId;
        if (!objectId) continue;

        const val = this.extractValue(obj);
        if (typeof val !== 'number' || Number.isNaN(val)) continue;

        const key = objectKey(objectId.type, objectId.instance);
        const mapper = POLL_VALUE_MAPPINGS[key];
        if (mapper) mapper(val, target);
        this.reconcileObservedWriteStatus(unit, key, val, pollTime);
        unit.probeValues.set(key, val);
      }

      const extractTemp = selectExtractTemperature(target.extractTempPrimary, target.extractTempAlt);
      if (extractTemp !== undefined) {
        target.data['measure_temperature.extract'] = extractTemp;
      }
      return target.data;
    }

    private reconcileObservedWriteStatus(unit: UnitState, key: string, value: number, pollTime: number) {
      const pending = unit.pendingWriteErrors.get(key);
      if (pending && pending.value !== null && valuesMatch(value, pending.value)) {
        this.log(`[UnitRegistry] Write error cleared for ${key}: now ${value} (was code ${pending.code})`);
        unit.pendingWriteErrors.delete(key);
      }
      this.reconcileVentilationWriteContext(unit, key, value, pollTime);
    }

    private reconcileVentilationWriteContext(unit: UnitState, key: string, value: number, pollTime: number) {
      if (key !== VENTILATION_MODE_KEY || !unit.writeContext) return;
      const context = unit.writeContext.get(key);
      if (!context) return;

      if (context.value !== value && pollTime - context.at < 60000) {
        this.log(
          `[UnitRegistry] Ventilation mode mismatch after write: expected ${context.value}`
          + ` for '${context.mode}', got ${value}`,
        );
        unit.writeContext.delete(key);
        return;
      }
      if (context.value === value) {
        unit.writeContext.delete(key);
      }
    }

    private handlePollFailure(unit: UnitState) {
      unit.consecutiveFailures++;
      if (unit.consecutiveFailures >= MAX_BACNET_CONSECUTIVE_FAILURES && unit.available) {
        unit.available = false;
        this.log(
          `[UnitRegistry] Unit ${unit.unitId} marked unavailable after`
          + ` ${unit.consecutiveFailures} consecutive failures`,
        );
        for (const device of unit.devices) {
          this.logDetachedPromiseError(
            device.setUnavailable('Device unreachable — will auto-reconnect when found'),
            `[UnitRegistry] Failed to set device unavailable for ${unit.unitId}:`,
          );
        }
        this.startRediscovery(unit);
      }
    }

    private handlePollSuccess(unit: UnitState) {
      const previousFailureCount = unit.consecutiveFailures;
      unit.consecutiveFailures = 0;
      if (unit.transport === 'cloud' && previousFailureCount > 0) {
        this.getLogger()?.info('registry.cloud_poll.recovered', 'Cloud poll recovered', {
          unitId: unit.unitId,
          plantId: unit.cloud?.plantId,
          previousFailureCount,
        });
      }
      if (!unit.available) {
        unit.available = true;
        const location = unit.transport === 'cloud' ? 'cloud' : unit.ip;
        this.log(
          `[UnitRegistry] Unit ${unit.unitId} is available again (${location})`,
        );
        for (const device of unit.devices) {
          this.logDetachedPromiseError(
            device.setAvailable(),
            `[UnitRegistry] Failed to set device available for ${unit.unitId}:`,
          );
        }
        if (unit.transport !== 'cloud') {
          this.stopRediscovery(unit);
        }
      }
    }

    private startRediscovery(unit: UnitState) {
      if (unit.rediscoverInterval) return; // already running
      this.log(
        `[UnitRegistry] Starting rediscovery for ${unit.unitId} (serial ${unit.serial})`,
      );

      const doRediscovery = async () => {
        const found = await this.dependencies.discoverFlexitUnits({
          timeoutMs: 5000,
          burstCount: 3,
          burstIntervalMs: 300,
        });
        const match = found.find((u) => u.serialNormalized === unit.unitId);
        if (!match) return;

        const rediscoveredIp = String(match.ip || '').trim();
        const rediscoveredPort = normalizeBacnetPort(match.bacnetPort);
        if (!rediscoveredIp || rediscoveredPort === undefined) {
          this.log(
            `[UnitRegistry] Ignoring invalid rediscovered endpoint for ${unit.unitId}:`
            + ` ${rediscoveredIp || '<empty>'}:${String(match.bacnetPort)}`,
          );
          return;
        }

        const ipChanged = rediscoveredIp !== unit.ip;
        const portChanged = rediscoveredPort !== unit.bacnetPort;

        if (ipChanged || portChanged) {
          this.log(
            `[UnitRegistry] Rediscovered ${unit.unitId} at ${rediscoveredIp}:${rediscoveredPort}`
            + ` (was ${unit.ip}:${unit.bacnetPort})`,
          );
          unit.ip = rediscoveredIp;
          unit.bacnetPort = rediscoveredPort;
          await this.persistConnectionSettings(unit);
        } else {
          this.log(`[UnitRegistry] Rediscovered ${unit.unitId} at same address, retrying poll`);
        }

        // Trigger an immediate poll to verify connectivity
        this.pollUnit(unit.unitId);
      };

      // Run immediately, then on interval
      this.logDetachedPromiseError(
        doRediscovery(),
        `[UnitRegistry] Rediscovery error for ${unit.unitId}:`,
      );
      unit.rediscoverInterval = setInterval(() => {
        this.logDetachedPromiseError(
          doRediscovery(),
          `[UnitRegistry] Rediscovery error for ${unit.unitId}:`,
        );
      }, REDISCOVERY_INTERVAL_MS);
    }

    private stopRediscovery(unit: UnitState) {
      if (unit.rediscoverInterval) {
        clearInterval(unit.rediscoverInterval);
        unit.rediscoverInterval = null;
      }
    }

    private distributeData(unit: UnitState, data: Record<string, number>) {
      const dehumidificationActive = resolveDehumidificationActive(data);
      const freeCoolingActive = resolveFreeCoolingActive(data);
      const ventilationStopped = resolveVentilationStopped(data);
      const deicingActive = resolveDeicingActive(data);
      this.observeDehumidificationState(unit, dehumidificationActive);
      this.observeFreeCoolingState(unit, freeCoolingActive);
      this.observeVentilationStoppedState(unit, ventilationStopped);
      this.observeHeatingCoilState(unit, data.heating_coil_enabled);

      const mode = this.resolveFanMode(unit, data);
      const setpointMode = this.resolveCurrentFanSetpointMode(data, mode);
      const temperatureMode = this.resolveCurrentTemperatureSetpointMode(data, mode);

      for (const device of unit.devices) {
        this.applyMappedCapabilities(device, data);
        this.applyCurrentTargetTemperatureCapability(device, data, temperatureMode);
        this.applyCurrentFanSetpointCapabilities(unit, device, data, setpointMode);
        this.syncTargetTemperatureSettings(device, data);
        this.syncFreeCoolingSettings(device, data);
        this.syncDeicingSettings(device, data);
        this.syncReadOnlyLabelSettings(device, data);
        this.syncFanProfileSettings(device, data);
        this.syncFireplaceDurationSetting(device, data[FIREPLACE_DURATION_DATA_KEY]);
        this.syncHighDurationSetting(device, data[HIGH_DURATION_DATA_KEY]);
        this.syncFilterIntervalSetting(device, data.filter_limit);
        const filterLife = this.computeFilterLife(data);
        if (filterLife !== undefined) this.setCapability(device, 'measure_hepa_filter', filterLife);
        if (dehumidificationActive !== undefined) {
          this.setCapability(device, DEHUMIDIFICATION_ACTIVE_CAPABILITY, dehumidificationActive);
        }
        if (freeCoolingActive !== undefined) {
          this.setCapability(device, FREE_COOLING_ACTIVE_CAPABILITY, freeCoolingActive);
        }
        if (ventilationStopped !== undefined) {
          this.setCapability(device, VENTILATION_STOPPED_CAPABILITY, ventilationStopped);
        }
        if (deicingActive !== undefined) {
          this.setCapability(device, DEICING_ACTIVE_CAPABILITY, deicingActive);
        }
        if (mode !== undefined) this.setCapability(device, 'fan_mode', mode);
      }
    }

    private resolveCurrentFanSetpointMode(
      data: Record<string, number>,
      resolvedMode: string | undefined,
    ): FanProfileMode | undefined {
      if (data.operation_mode !== undefined) {
        const operationMode = Math.round(data.operation_mode);
        if (operationMode === OPERATION_MODE_VALUES.COOKER_HOOD) return 'cooker';
      }

      if (resolvedMode && isFanProfileMode(resolvedMode)) {
        return resolvedMode;
      }

      if (data.operation_mode !== undefined) {
        const mapped = mapOperationMode(Math.round(data.operation_mode));
        if (isFanProfileMode(mapped)) return mapped;
      }

      if (data.ventilation_mode !== undefined) {
        return mapVentilationMode(Math.round(data.ventilation_mode));
      }

      return undefined;
    }

    private resolveCurrentTemperatureSetpointMode(
      data: Record<string, number>,
      resolvedMode: string | undefined,
    ): TargetTemperatureMode | undefined {
      if (resolvedMode) return resolvedMode === 'away' ? 'away' : 'home';

      if (data.operation_mode !== undefined) {
        const mapped = mapOperationMode(Math.round(data.operation_mode));
        return mapped === 'away' ? 'away' : 'home';
      }

      if (data.ventilation_mode !== undefined) {
        const mapped = mapVentilationMode(Math.round(data.ventilation_mode));
        return mapped === 'away' ? 'away' : 'home';
      }

      if (data.comfort_button !== undefined) {
        return data.comfort_button === 0 ? 'away' : 'home';
      }

      const homeValue = data[TARGET_TEMPERATURE_DATA_KEYS.home];
      if (homeValue !== undefined && Number.isFinite(homeValue)) return 'home';
      const awayValue = data[TARGET_TEMPERATURE_DATA_KEYS.away];
      if (awayValue !== undefined && Number.isFinite(awayValue)) return 'away';
      return undefined;
    }

    private applyCurrentTargetTemperatureCapability(
      device: FlexitDevice,
      data: Record<string, number>,
      mode: TargetTemperatureMode | undefined,
    ) {
      const selectedMode = mode ?? 'home';
      const selectedKey = TARGET_TEMPERATURE_DATA_KEYS[selectedMode];
      let nextValue = data[selectedKey];

      if (nextValue === undefined || !Number.isFinite(nextValue)) {
        const fallbackMode = selectedMode === 'away' ? 'home' : 'away';
        const fallbackValue = data[TARGET_TEMPERATURE_DATA_KEYS[fallbackMode]];
        if (fallbackValue !== undefined && Number.isFinite(fallbackValue)) {
          nextValue = fallbackValue;
        }
      }

      if (nextValue === undefined || !Number.isFinite(nextValue)) return;
      this.setCapability(device, 'target_temperature', normalizeTargetTemperature(nextValue));
    }

    private applyCurrentFanSetpointCapabilities(
      unit: UnitState,
      device: FlexitDevice,
      data: Record<string, number>,
      mode: FanProfileMode | undefined,
    ) {
      if (!mode) return;

      let observedAny = false;
      for (const fan of ['supply', 'exhaust'] as const) {
        const profileKey = FAN_PROFILE_DATA_KEYS[mode][fan];
        const profileValue = data[profileKey];
        if (profileValue === undefined || !Number.isFinite(profileValue)) continue;

        let normalized: number;
        try {
          normalized = normalizeFanProfilePercent(profileValue, mode, fan);
        } catch (error) {
          this.log(`[UnitRegistry] Invalid current fan setpoint ${mode}.${fan}:`, error);
          continue;
        }

        observedAny = true;
        const capability = CURRENT_FAN_SETPOINT_CAPABILITIES[fan];
        this.setCapability(device, capability, normalized);

        const previous = unit.currentFanSetpoints[fan];
        const changed = previous === undefined
          || !valuesMatch(previous, normalized)
          || unit.currentFanSetpointMode !== mode;
        if (unit.currentFanSetpointsInitialized && changed) {
          this.triggerFanSetpointChanged({
            device,
            fan,
            mode,
            setpointPercent: normalized,
          });
        }
        unit.currentFanSetpoints[fan] = normalized;
      }

      if (observedAny) {
        unit.currentFanSetpointMode = mode;
        unit.currentFanSetpointsInitialized = true;
      }
    }

    private triggerFanSetpointChanged(event: FanSetpointChangedEvent) {
      if (!this.fanSetpointChangedHandler) return;
      try {
        this.fanSetpointChangedHandler(event);
      } catch (error) {
        this.log('[UnitRegistry] Failed to handle fan setpoint changed callback:', error);
      }
    }

    private observeDehumidificationState(
      unit: UnitState,
      active: boolean | undefined,
    ) {
      if (active === undefined) return;

      if (!unit.dehumidificationStateInitialized) {
        unit.dehumidificationActive = active;
        unit.dehumidificationStateInitialized = true;
        return;
      }
      if (unit.dehumidificationActive === active) return;

      unit.dehumidificationActive = active;
      for (const device of unit.devices) {
        this.triggerDehumidificationStateChanged({
          device,
          active,
        });
      }
    }

    private triggerDehumidificationStateChanged(event: DehumidificationStateChangedEvent) {
      if (!this.dehumidificationStateChangedHandler) return;
      try {
        this.dehumidificationStateChangedHandler(event);
      } catch (error) {
        this.log('[UnitRegistry] Failed to handle dehumidification state changed callback:', error);
      }
    }

    private observeFreeCoolingState(unit: UnitState, active: boolean | undefined) {
      if (active === undefined) return;

      if (!unit.freeCoolingStateInitialized) {
        unit.freeCoolingActive = active;
        unit.freeCoolingStateInitialized = true;
        return;
      }
      if (unit.freeCoolingActive === active) return;

      unit.freeCoolingActive = active;
      for (const device of unit.devices) {
        this.triggerFreeCoolingStateChanged({
          device,
          active,
        });
      }
    }

    private triggerFreeCoolingStateChanged(event: FreeCoolingStateChangedEvent) {
      if (!this.freeCoolingStateChangedHandler) return;
      try {
        this.freeCoolingStateChangedHandler(event);
      } catch (error) {
        this.log('[UnitRegistry] Failed to handle free cooling state changed callback:', error);
      }
    }

    private observeVentilationStoppedState(unit: UnitState, stopped: boolean | undefined) {
      if (stopped === undefined) return;

      if (!unit.ventilationStoppedStateInitialized) {
        unit.ventilationStopped = stopped;
        unit.ventilationStoppedStateInitialized = true;
        return;
      }
      if (unit.ventilationStopped === stopped) return;

      unit.ventilationStopped = stopped;
      for (const device of unit.devices) {
        this.triggerVentilationStoppedStateChanged({
          device,
          stopped,
        });
      }
    }

    private triggerVentilationStoppedStateChanged(event: VentilationStoppedStateChangedEvent) {
      if (!this.ventilationStoppedStateChangedHandler) return;
      try {
        this.ventilationStoppedStateChangedHandler(event);
      } catch (error) {
        this.log('[UnitRegistry] Failed to handle ventilation stopped state changed callback:', error);
      }
    }

    private parseHeatingCoilEnabled(value: number): boolean {
      return Math.round(value) !== HEATING_COIL_OFF;
    }

    private observeHeatingCoilState(unit: UnitState, rawValue: number | undefined) {
      if (rawValue === undefined || !Number.isFinite(rawValue)) return;

      const enabled = this.parseHeatingCoilEnabled(rawValue);
      if (!unit.heatingCoilStateInitialized) {
        unit.heatingCoilEnabled = enabled;
        unit.heatingCoilStateInitialized = true;
        return;
      }
      if (unit.heatingCoilEnabled === enabled) return;

      unit.heatingCoilEnabled = enabled;
      for (const device of unit.devices) {
        this.triggerHeatingCoilStateChanged({
          device,
          enabled,
        });
      }
    }

    private triggerHeatingCoilStateChanged(event: HeatingCoilStateChangedEvent) {
      if (!this.heatingCoilStateChangedHandler) return;
      try {
        this.heatingCoilStateChangedHandler(event);
      } catch (error) {
        this.log('[UnitRegistry] Failed to handle heating coil state changed callback:', error);
      }
    }

    private computeFilterLife(data: Record<string, number>) {
      const filterTime = data.filter_time;
      const filterLimit = data.filter_limit;
      if (filterTime === undefined || filterLimit === undefined || filterLimit <= 0) return undefined;

      const filterLife = Math.max(0, (1 - (filterTime / filterLimit)) * 100);
      return parseFloat(filterLife.toFixed(1));
    }

    private normalizeFilterChangeIntervalHours(value: unknown): number {
      const numeric = Number(value);
      if (!Number.isFinite(numeric)) {
        throw new Error('Filter change interval must be numeric');
      }

      const rounded = Math.round(numeric);
      if (
        rounded < MIN_FILTER_CHANGE_INTERVAL_HOURS
        || rounded > MAX_FILTER_CHANGE_INTERVAL_HOURS
      ) {
        throw new Error(
          `Filter change interval must be between ${MIN_FILTER_CHANGE_INTERVAL_HOURS}`
          + ` and ${MAX_FILTER_CHANGE_INTERVAL_HOURS} hours`,
        );
      }
      return rounded;
    }

    private updateDeviceSettings(device: FlexitDevice, settings: Record<string, any>) {
      if (typeof device.applyRegistrySettings === 'function') {
        return device.applyRegistrySettings(settings);
      }
      if (typeof device.setSettings === 'function') return device.setSettings(settings);
      if (typeof device.setSetting === 'function') return device.setSetting(settings);
      return Promise.resolve();
    }

    private async persistConnectionSettings(unit: UnitState) {
      const normalizedIp = String(unit.ip || '').trim();
      const normalizedPort = normalizeBacnetPort(unit.bacnetPort);
      if (!normalizedIp || normalizedPort === undefined) {
        this.log(
          `[UnitRegistry] Skipping connection settings sync for ${unit.unitId};`
          + ` invalid endpoint ${normalizedIp || '<empty>'}:${String(unit.bacnetPort)}`,
        );
        return;
      }

      const pendingUpdates: Array<Promise<void>> = [];
      for (const device of unit.devices) {
        const currentIp = String(device.getSetting(BACNET_IP_SETTING) || '').trim();
        const currentPort = normalizeBacnetPort(device.getSetting(BACNET_PORT_SETTING));
        if (currentIp === normalizedIp && currentPort === normalizedPort) continue;

        pendingUpdates.push(this.updateDeviceSettings(device, {
          [BACNET_IP_SETTING]: normalizedIp,
          [BACNET_PORT_SETTING]: String(normalizedPort),
        }).catch((err) => {
          this.log(
            `[UnitRegistry] Failed to sync connection settings for ${device.getData().unitId}:`,
            err,
          );
        }));
      }

      await Promise.allSettled(pendingUpdates);
    }

    private syncTargetTemperatureSettings(device: FlexitDevice, data: Record<string, number>) {
      const updates: Record<string, number> = {};
      for (const mode of ['home', 'away'] as const) {
        const dataKey = TARGET_TEMPERATURE_DATA_KEYS[mode];
        const setpoint = data[dataKey];
        if (setpoint === undefined || !Number.isFinite(setpoint)) continue;

        const settingKey = TARGET_TEMPERATURE_SETTING_KEYS[mode];
        const normalizedSetpoint = normalizeTargetTemperature(setpoint);
        const currentSettingValue = Number(device.getSetting(settingKey));
        if (!Number.isFinite(currentSettingValue) || !valuesMatch(currentSettingValue, normalizedSetpoint)) {
          updates[settingKey] = normalizedSetpoint;
        }
      }

      if (Object.keys(updates).length === 0) return;

      this.updateDeviceSettings(device, updates).catch((err) => {
        this.log(`[UnitRegistry] Failed to sync target temperature settings for ${device.getData().unitId}:`, err);
      });
    }

    private syncFreeCoolingSettings(device: FlexitDevice, data: Record<string, number>) {
      const updates: Record<string, boolean | number> = {};

      const enabled = resolveBinaryFlag(data.free_cooling_enabled);
      const currentEnabled = device.getSetting(FREE_COOLING_ENABLED_SETTING);
      if (enabled !== undefined && currentEnabled !== enabled) {
        updates[FREE_COOLING_ENABLED_SETTING] = enabled;
      }

      this.collectNumericSettingUpdates(device, data, [
        {
          dataKey: 'free_cooling_temperature_setpoint',
          settingKey: FREE_COOLING_TEMPERATURE_SETPOINT_SETTING,
          normalize: normalizeFreeCoolingTemperature,
        },
        {
          dataKey: 'free_cooling_outside_temperature_limit',
          settingKey: FREE_COOLING_OUTSIDE_TEMPERATURE_LIMIT_SETTING,
          normalize: normalizeFreeCoolingTemperature,
        },
        {
          dataKey: 'free_cooling_min_on_time_seconds',
          settingKey: FREE_COOLING_MIN_ON_TIME_SECONDS_SETTING,
          normalize: normalizeFreeCoolingMinOnTimeSeconds,
        },
        ...Object.values(FREE_COOLING_DT_POINTS),
      ], updates);

      if (Object.keys(updates).length === 0) return;

      this.updateDeviceSettings(device, updates).catch((err) => {
        this.log(
          `[UnitRegistry] Failed to sync free cooling settings for ${device.getData().unitId}:`,
          err,
        );
      });
    }

    private syncDeicingSettings(device: FlexitDevice, data: Record<string, number>) {
      const updates: Record<string, boolean | number> = {};

      const enabled = resolveBinaryFlag(data[DEICING_ENABLED_SETTING]);
      if (enabled !== undefined && device.getSetting(DEICING_ENABLED_SETTING) !== enabled) {
        updates[DEICING_ENABLED_SETTING] = enabled;
      }
      this.collectNumericSettingUpdates(device, data, Object.values(DEICING_PERCENT_POINTS), updates);

      if (Object.keys(updates).length === 0) return;

      this.updateDeviceSettings(device, updates).catch((err) => {
        this.log(
          `[UnitRegistry] Failed to sync de-icing settings for ${device.getData().unitId}:`,
          err,
        );
      });
    }

    /**
     * Adds a setting update for every polled value that normalizes cleanly and differs from
     * the device setting. Values the normalizer rejects (out of range) are ignored. The poll
     * data key defaults to the setting key.
     */
    private collectNumericSettingUpdates(
      device: FlexitDevice,
      data: Record<string, number>,
      settings: ReadonlyArray<{
        dataKey?: string;
        settingKey: string;
        normalize: (value: unknown) => number;
      }>,
      updates: Record<string, boolean | number>,
    ) {
      for (const { dataKey, settingKey, normalize } of settings) {
        const rawValue = data[dataKey ?? settingKey];
        if (rawValue === undefined || !Number.isFinite(rawValue)) continue;

        const normalized = tryNormalizeValue(rawValue, normalize);
        if (normalized === undefined) continue;
        const current = Number(device.getSetting(settingKey));
        if (!Number.isFinite(current) || !valuesMatch(current, normalized)) {
          updates[settingKey] = normalized;
        }
      }
    }

    private syncReadOnlyLabelSettings(device: FlexitDevice, data: Record<string, number>) {
      const updates: Record<string, string> = {};

      for (const { settingKey, format } of READ_ONLY_LABEL_POINTS) {
        const rawValue = data[settingKey];
        if (rawValue === undefined || !Number.isFinite(rawValue)) continue;

        const label = format(rawValue);
        if (label === undefined || device.getSetting(settingKey) === label) continue;
        updates[settingKey] = label;
      }

      if (Object.keys(updates).length === 0) return;

      this.updateDeviceSettings(device, updates).catch((err) => {
        this.log(
          `[UnitRegistry] Failed to sync read-only unit settings for ${device.getData().unitId}:`,
          err,
        );
      });
    }

    private syncFanProfileSettings(device: FlexitDevice, data: Record<string, number>) {
      const updates: Record<string, number> = {};

      for (const mode of FAN_PROFILE_MODES) {
        for (const fan of ['supply', 'exhaust'] as const) {
          const dataKey = FAN_PROFILE_DATA_KEYS[mode][fan];
          const nextValue = data[dataKey];
          if (nextValue === undefined || !Number.isFinite(nextValue)) continue;

          const normalized = Math.round(nextValue);
          if (normalized < MIN_FAN_PROFILE_PERCENT || normalized > MAX_FAN_PROFILE_PERCENT) {
            this.log(
              `[UnitRegistry] Ignoring out-of-range ${mode} ${fan} fan profile value`
              + ` ${nextValue} from ${device.getData().unitId}`,
            );
            continue;
          }
          const settingKey = FAN_PROFILE_SETTING_KEYS[mode][fan];
          const current = Number(device.getSetting(settingKey));
          const inSync = Number.isFinite(current) && Math.abs(current - normalized) < 0.5;
          if (!inSync) {
            updates[settingKey] = normalized;
          }
        }
      }

      if (Object.keys(updates).length === 0) return;

      this.updateDeviceSettings(device, updates).catch((err) => {
        this.log(`[UnitRegistry] Failed to sync fan profile settings for ${device.getData().unitId}:`, err);
      });
    }

    private syncFireplaceDurationSetting(device: FlexitDevice, runtimeValue: number | undefined) {
      if (runtimeValue === undefined || !Number.isFinite(runtimeValue)) return;

      let normalizedRuntime: number;
      try {
        normalizedRuntime = normalizeFireplaceDurationMinutes(runtimeValue);
      } catch (error) {
        this.log(
          `[UnitRegistry] Ignoring out-of-range fireplace duration ${runtimeValue}`
          + ` from ${device.getData().unitId}:`,
          error,
        );
        return;
      }
      const currentSettingValue = Number(device.getSetting(FIREPLACE_DURATION_SETTING));
      if (Number.isFinite(currentSettingValue) && Math.abs(currentSettingValue - normalizedRuntime) < 0.5) {
        return;
      }

      this.updateDeviceSettings(device, {
        [FIREPLACE_DURATION_SETTING]: normalizedRuntime,
      }).catch((err) => {
        this.log(`[UnitRegistry] Failed to sync fireplace duration setting for ${device.getData().unitId}:`, err);
      });
    }

    private syncHighDurationSetting(device: FlexitDevice, runtimeValue: number | undefined) {
      if (runtimeValue === undefined || !Number.isFinite(runtimeValue)) return;

      let normalizedRuntime: number;
      try {
        normalizedRuntime = normalizeHighDurationMinutes(runtimeValue);
      } catch (error) {
        this.log(
          `[UnitRegistry] Ignoring out-of-range high duration ${runtimeValue}`
          + ` from ${device.getData().unitId}:`,
          error,
        );
        return;
      }
      const currentSettingValue = Number(device.getSetting(HIGH_DURATION_SETTING));
      if (Number.isFinite(currentSettingValue) && Math.abs(currentSettingValue - normalizedRuntime) < 0.5) {
        return;
      }

      this.updateDeviceSettings(device, {
        [HIGH_DURATION_SETTING]: normalizedRuntime,
      }).catch((err) => {
        this.log(`[UnitRegistry] Failed to sync high duration setting for ${device.getData().unitId}:`, err);
      });
    }

    private syncFilterIntervalSetting(device: FlexitDevice, filterLimit: number | undefined) {
      if (filterLimit === undefined || !Number.isFinite(filterLimit) || filterLimit <= 0) return;

      const normalizedHours = Math.round(filterLimit);
      const normalizedMonths = filterIntervalHoursToMonths(
        normalizedHours,
        (message) => this.log(message),
      );
      const currentMonths = Number(device.getSetting(FILTER_CHANGE_INTERVAL_MONTHS_SETTING));
      const currentHours = Number(device.getSetting(FILTER_CHANGE_INTERVAL_HOURS_LEGACY_SETTING));
      const monthsInSync = Number.isFinite(currentMonths) && Math.abs(currentMonths - normalizedMonths) < 0.5;
      const hoursInSync = Number.isFinite(currentHours) && Math.abs(currentHours - normalizedHours) < 0.5;
      if (monthsInSync && (!Number.isFinite(currentHours) || hoursInSync)) return;

      this.updateDeviceSettings(device, {
        [FILTER_CHANGE_INTERVAL_MONTHS_SETTING]: normalizedMonths,
        [FILTER_CHANGE_INTERVAL_HOURS_LEGACY_SETTING]: normalizedHours,
      }).catch((err) => {
        this.log(`[UnitRegistry] Failed to sync filter interval settings for ${device.getData().unitId}:`, err);
      });
    }

    private resolveFanMode(unit: UnitState, data: Record<string, number>): string | undefined {
      if (!MODE_SIGNAL_KEYS.some((key) => data[key] !== undefined)) return undefined;

      const tempOpActive = (data.remaining_temp_vent_op ?? 0) > 0;
      if (unit.deferredMode === 'fireplace' && !tempOpActive && data.rapid_active !== 1) {
        unit.deferredMode = undefined;
        unit.deferredSince = undefined;
        this.log(`[UnitRegistry] Retrying deferred fireplace for ${unit.unitId}`);
        this.logDetachedPromiseError(
          this.setFanMode(unit.unitId, 'fireplace'),
          `[UnitRegistry] Deferred fireplace retry failed for ${unit.unitId}:`,
        );
      }

      const mode = this.resolveFanModeFromSignals(data, tempOpActive);
      if (!mode) return undefined;

      this.logModeMismatch(unit, mode, data);
      return mode;
    }

    private resolveFanModeFromSignals(
      data: Record<string, number>,
      tempOpActive: boolean = (data.remaining_temp_vent_op ?? 0) > 0,
    ): 'home' | 'away' | 'high' | 'fireplace' | 'cooker' | undefined {
      if (!MODE_SIGNAL_KEYS.some((key) => data[key] !== undefined)) return undefined;

      const operationMode = Math.round(data.operation_mode ?? NaN);
      const operationModeMapped = data.operation_mode !== undefined
        ? mapOperationMode(operationMode)
        : undefined;
      const rfMode = MODE_RF_INPUT_MAP[Math.round(data.mode_rf_input ?? NaN)];
      if (
        data.fireplace_active === 1
        || operationModeMapped === 'fireplace'
        || rfMode === 'fireplace'
      ) {
        return 'fireplace';
      }

      let mode = this.resolveBaseMode(data, tempOpActive);
      if (data.rapid_active === 1) mode = 'high';
      return mode;
    }

    private resolveBaseMode(
      data: Record<string, number>,
      tempOpActive: boolean,
    ): 'home' | 'away' | 'high' | 'fireplace' | 'cooker' {
      const rfMode = MODE_RF_INPUT_MAP[Math.round(data.mode_rf_input ?? NaN)];
      const operationMode = Math.round(data.operation_mode ?? NaN);
      const ventilationMode = Math.round(data.ventilation_mode ?? NaN);
      const operationModeMapped = data.operation_mode !== undefined ? mapOperationMode(operationMode) : undefined;
      const ventilationModeMapped = data.ventilation_mode !== undefined
        ? mapVentilationMode(ventilationMode)
        : undefined;

      if (
        operationModeMapped === 'fireplace'
        || operationModeMapped === 'cooker'
        || operationModeMapped === 'high'
      ) {
        return operationModeMapped;
      }
      if (ventilationModeMapped === 'high') return 'high';
      if (rfMode === 'high' || rfMode === 'fireplace') return rfMode;

      // Real units can briefly keep operation_mode at HOME after BV:50 has already switched to AWAY.
      if (data.comfort_button === 0) return 'away';

      if (operationModeMapped) return operationModeMapped;
      if (ventilationModeMapped) return ventilationModeMapped;
      if (rfMode) return rfMode;
      if (tempOpActive) {
        if ((data.remaining_fireplace_vent ?? 0) > 0) return 'fireplace';
        if ((data.remaining_rapid_vent ?? 0) > 0) return 'high';
        if (data.comfort_button === 1) return 'home';
        return 'away';
      }
      return data.comfort_button === 1 ? 'home' : 'away';
    }

    private logModeMismatch(unit: UnitState, mode: string, data: Record<string, number>) {
      const { expectedMode, expectedModeAt } = unit;
      if (!expectedMode) return;

      if (expectedMode === mode) {
        unit.lastMismatchKey = undefined;
        return;
      }

      if (expectedModeAt !== undefined && (Date.now() - expectedModeAt) < MODE_MISMATCH_GRACE_MS) {
        return;
      }

      const comfortOff = data.comfort_button === 0;
      const awayDelayActive = data.away_delay_active === 1;
      if (expectedMode === 'away' && comfortOff && awayDelayActive) {
        const mismatchKey = `${expectedMode}->pending`;
        if (unit.lastMismatchKey === mismatchKey) return;
        unit.lastMismatchKey = mismatchKey;
        const delay = data.comfort_delay ?? 'unknown';
        this.log(`[UnitRegistry] Away pending for ${unit.unitId}: delay active (configured ${delay} min)`);
        return;
      }

      const mismatchKey = `${expectedMode}->${mode}`;
      if (unit.lastMismatchKey === mismatchKey) return;
      unit.lastMismatchKey = mismatchKey;
      this.log(
        `[UnitRegistry] Mode mismatch for ${unit.unitId}: expected '${expectedMode}' got '${mode}'`
        + ` (comfort=${formatModeSignalValue(data.comfort_button)}`
        + ` vent=${formatModeSignalValue(data.ventilation_mode)}`
        + ` op=${formatModeSignalValue(data.operation_mode)}`
        + ` rapid=${formatModeSignalValue(data.rapid_active)}`
        + ` fireplace=${formatModeSignalValue(data.fireplace_active)}`
        + ` tempRem=${formatModeSignalValue(data.remaining_temp_vent_op)}`
        + ` rapidRem=${formatModeSignalValue(data.remaining_rapid_vent)}`
        + ` fireplaceRem=${formatModeSignalValue(data.remaining_fireplace_vent)}`
        + ` rf=${formatModeSignalValue(data.mode_rf_input)})`,
      );
    }

    private hasPendingWriteValue(unit: UnitState, key: string, value: number) {
      const lastWrite = unit.lastWriteValues.get(key);
      const lastPollAt = unit.lastPollAt ?? 0;
      return Boolean(lastWrite && lastWrite.value === value && lastWrite.at > lastPollAt);
    }

    private applyMappedCapabilities(device: FlexitDevice, data: Record<string, number>) {
      for (const { dataKey, capability } of CAPABILITY_MAPPINGS) {
        const value = data[dataKey];
        if (value !== undefined) {
          this.setCapability(device, capability, value);
        }
      }
    }

    private setCapability(device: FlexitDevice, capability: string, value: number | string | boolean) {
      this.logDetachedPromiseError(
        device.setCapabilityValue(capability, value),
        () => `[UnitRegistry] Failed to set capability '${capability}' for ${device.getData().unitId}:`,
      );
    }

    async getDehumidificationActive(unitId: string): Promise<boolean> {
      const unit = this.units.get(unitId);
      if (!unit) throw new Error('Unit not found');

      // Bootstrap from BACnet if a flow condition is evaluated before the first poll has
      // populated the controller-driven dehumidification state.
      if (unit.dehumidificationStateInitialized && typeof unit.dehumidificationActive === 'boolean') {
        return unit.dehumidificationActive;
      }

      const client = this.dependencies.getBacnetClient(unit.bacnetPort);
      const readResults = await Promise.allSettled([
        this.readPresentValue(client, unit, BACNET_OBJECTS.dehumidificationFanControl),
        this.readPresentValue(client, unit, BACNET_OBJECTS.dehumidificationSlopeRequest),
      ]);

      const mergedData: Record<string, number> = {};
      const cachedSignals = [
        {
          probeKey: DEHUMIDIFICATION_FAN_CONTROL_KEY,
          dataKey: 'dehumidification_fan_control',
        },
        {
          probeKey: DEHUMIDIFICATION_SLOPE_REQUEST_KEY,
          dataKey: 'dehumidification_request_by_slope',
        },
      ] as const;

      for (const { probeKey, dataKey } of cachedSignals) {
        const cachedValue = unit.probeValues.get(probeKey);
        if (typeof cachedValue === 'number' && Number.isFinite(cachedValue)) {
          mergedData[dataKey] = cachedValue;
        }
      }

      const [fanControlResult, slopeRequestResult] = readResults;
      if (fanControlResult.status === 'fulfilled') {
        mergedData.dehumidification_fan_control = fanControlResult.value;
        unit.probeValues.set(DEHUMIDIFICATION_FAN_CONTROL_KEY, fanControlResult.value);
      }
      if (slopeRequestResult.status === 'fulfilled') {
        mergedData.dehumidification_request_by_slope = slopeRequestResult.value;
        unit.probeValues.set(DEHUMIDIFICATION_SLOPE_REQUEST_KEY, slopeRequestResult.value);
      }

      const active = resolveDehumidificationActive(mergedData);
      if (active === undefined) {
        const firstReadError = readResults.find((result) => result.status === 'rejected');
        if (firstReadError?.status === 'rejected') {
          this.log(
            `[UnitRegistry] Failed to bootstrap dehumidification state for ${unitId}:`,
            firstReadError.reason,
          );
        }
        throw new Error('Dehumidification state unavailable');
      }

      unit.dehumidificationActive = active;
      unit.dehumidificationStateInitialized = true;
      return active;
    }

    async getFreeCoolingActive(unitId: string): Promise<boolean> {
      const unit = this.units.get(unitId);
      if (!unit) throw new Error('Unit not found');

      if (unit.freeCoolingStateInitialized && typeof unit.freeCoolingActive === 'boolean') {
        return unit.freeCoolingActive;
      }

      let mergedData: Record<string, number> = {};
      const cachedValue = unit.probeValues.get(ACTUAL_VENTILATION_MODE_KEY);
      if (typeof cachedValue === 'number' && Number.isFinite(cachedValue)) {
        mergedData = {
          free_cooling_actual_mode: cachedValue,
        };
      }

      if (unit.transport === 'cloud') {
        await this.cloudPollUnit(unit);
        const cloudValue = unit.probeValues.get(ACTUAL_VENTILATION_MODE_KEY);
        if (typeof cloudValue === 'number' && Number.isFinite(cloudValue)) {
          mergedData.free_cooling_actual_mode = cloudValue;
        }
      } else {
        const client = this.dependencies.getBacnetClient(unit.bacnetPort);
        try {
          const modeValue = await this.readPresentValue(client, unit, BACNET_OBJECTS.actualVentilationMode);
          unit.probeValues.set(ACTUAL_VENTILATION_MODE_KEY, modeValue);
          mergedData.free_cooling_actual_mode = modeValue;
        } catch (error) {
          if (!('free_cooling_actual_mode' in mergedData)) {
            this.log(
              `[UnitRegistry] Failed to bootstrap free cooling state for ${unitId}:`,
              error,
            );
          }
        }
      }

      const active = resolveFreeCoolingActive(mergedData);
      if (active === undefined) {
        throw new Error('Free cooling state unavailable');
      }

      unit.freeCoolingActive = active;
      unit.freeCoolingStateInitialized = true;
      return active;
    }

    async getVentilationStopped(unitId: string): Promise<boolean> {
      const unit = this.units.get(unitId);
      if (!unit) throw new Error('Unit not found');

      if (unit.ventilationStoppedStateInitialized && typeof unit.ventilationStopped === 'boolean') {
        return unit.ventilationStopped;
      }

      const mergedData: Record<string, number> = {};
      const cachedVentilationMode = unit.probeValues.get(VENTILATION_MODE_KEY);
      if (typeof cachedVentilationMode === 'number' && Number.isFinite(cachedVentilationMode)) {
        mergedData.ventilation_mode = cachedVentilationMode;
      }
      const cachedOperationMode = unit.probeValues.get(OPERATION_MODE_KEY);
      if (typeof cachedOperationMode === 'number' && Number.isFinite(cachedOperationMode)) {
        mergedData.operation_mode = cachedOperationMode;
      }

      if (unit.transport === 'cloud') {
        await this.cloudPollUnit(unit);
        const cloudVentilationMode = unit.probeValues.get(VENTILATION_MODE_KEY);
        if (typeof cloudVentilationMode === 'number' && Number.isFinite(cloudVentilationMode)) {
          mergedData.ventilation_mode = cloudVentilationMode;
        }
        const cloudOperationMode = unit.probeValues.get(OPERATION_MODE_KEY);
        if (typeof cloudOperationMode === 'number' && Number.isFinite(cloudOperationMode)) {
          mergedData.operation_mode = cloudOperationMode;
        }
      } else {
        const client = this.dependencies.getBacnetClient(unit.bacnetPort);
        // Both signals have to be read: the ventilation mode register is masked to AWAY
        // while the comfort button is off, so on its own it reports a stopped unit as
        // running. A stale cached value must not outlive a successful fresh read either.
        await Promise.all([
          this.bootstrapVentilationStoppedSignal(client, unit, {
            objectId: BACNET_OBJECTS.ventilationMode,
            probeKey: VENTILATION_MODE_KEY,
            dataKey: 'ventilation_mode',
          }, mergedData),
          this.bootstrapVentilationStoppedSignal(client, unit, {
            objectId: BACNET_OBJECTS.operationMode,
            probeKey: OPERATION_MODE_KEY,
            dataKey: 'operation_mode',
          }, mergedData),
        ]);
      }

      const stopped = resolveVentilationStopped(mergedData);
      if (stopped === undefined) {
        throw new Error('Ventilation stopped state unavailable');
      }

      unit.ventilationStopped = stopped;
      unit.ventilationStoppedStateInitialized = true;
      return stopped;
    }

    private async bootstrapVentilationStoppedSignal(
      client: any,
      unit: UnitState,
      signal: { objectId: { type: number; instance: number }; probeKey: string; dataKey: string },
      mergedData: Record<string, number>,
    ) {
      const { objectId, probeKey, dataKey } = signal;
      try {
        const value = await this.readPresentValue(client, unit, objectId);
        unit.probeValues.set(probeKey, value);
        mergedData[dataKey] = value;
      } catch (error) {
        if (!(dataKey in mergedData)) {
          this.log(
            `[UnitRegistry] Failed to bootstrap ${dataKey} for ${unit.unitId}:`,
            error,
          );
        }
      }
    }

    async getHeatingCoilEnabled(unitId: string): Promise<boolean> {
      const unit = this.units.get(unitId);
      if (!unit) throw new Error('Unit not found');

      const client = this.dependencies.getBacnetClient(unit.bacnetPort);
      try {
        const value = await this.readPresentValue(client, unit, BACNET_OBJECTS.heatingCoilEnable);
        const enabled = this.parseHeatingCoilEnabled(value);
        unit.probeValues.set(HEATING_COIL_ENABLE_KEY, value);
        unit.heatingCoilEnabled = enabled;
        unit.heatingCoilStateInitialized = true;
        return enabled;
      } catch (error) {
        if (unit.heatingCoilStateInitialized && typeof unit.heatingCoilEnabled === 'boolean') {
          this.log(
            `[UnitRegistry] Falling back to cached heating coil state for ${unitId} after read error:`,
            error,
          );
          return unit.heatingCoilEnabled;
        }

        const cachedValue = unit.probeValues.get(HEATING_COIL_ENABLE_KEY);
        if (typeof cachedValue === 'number' && Number.isFinite(cachedValue)) {
          const enabled = this.parseHeatingCoilEnabled(cachedValue);
          unit.heatingCoilEnabled = enabled;
          unit.heatingCoilStateInitialized = true;
          return enabled;
        }
        throw error;
      }
    }

    async toggleHeatingCoilEnabled(unitId: string): Promise<boolean> {
      const currentlyEnabled = await this.getHeatingCoilEnabled(unitId);
      const nextState = !currentlyEnabled;
      await this.setHeatingCoilEnabled(unitId, nextState);
      return nextState;
    }

    async setHeatingCoilEnabled(unitId: string, enabled: boolean) {
      const state = enabled ? 'on' : 'off';
      this.log(`[UnitRegistry] Setting heating coil ${state} for ${unitId}`);
      const unit = this.units.get(unitId);
      if (!unit) throw new Error('Unit not found');
      if (unit.transport === 'cloud') return this.cloudSetHeatingCoilEnabled(unit, enabled);
      const writeOptions: WriteOptions = {
        maxSegments: BacnetEnums.MaxSegmentsAccepted.SEGMENTS_0,
        maxApdu: BacnetEnums.MaxApduLengthAccepted.OCTETS_1476,
        priority: DEFAULT_WRITE_PRIORITY,
      };

      return this.enqueueWrite(unit, async () => {
        const context: FanModeWriteContext = {
          unit,
          mode: `heating_coil:${state}`,
          writeOptions,
          client: this.dependencies.getBacnetClient(unit.bacnetPort),
          ventilationModeKey: VENTILATION_MODE_KEY,
          comfortButtonKey: COMFORT_BUTTON_KEY,
        };

        const writeOk = await this.writeUpdate(context, {
          objectId: BACNET_OBJECTS.heatingCoilEnable,
          tag: BacnetEnums.ApplicationTags.ENUMERATED,
          value: enabled ? HEATING_COIL_ON : HEATING_COIL_OFF,
          priority: DEFAULT_WRITE_PRIORITY,
        });
        if (!writeOk) throw new Error(`Failed to set heating coil ${state}`);

        this.pollUnit(unitId);
      });
    }

    async setFanMode(unitId: string, mode: string) {
      this.log(`[UnitRegistry] Setting fan mode to '${mode}' for ${unitId}`);
      const unit = this.units.get(unitId);
      if (!unit) throw new Error('Unit not found');
      if (unit.transport === 'cloud') return this.enqueueWrite(unit, () => this.cloudSetFanMode(unit, mode));
      const writeOptions: WriteOptions = {
        maxSegments: BacnetEnums.MaxSegmentsAccepted.SEGMENTS_0,
        maxApdu: BacnetEnums.MaxApduLengthAccepted.OCTETS_1476,
        priority: DEFAULT_WRITE_PRIORITY,
      };

      return this.enqueueWrite(unit, () => this.applyFanMode(unit, mode, writeOptions));
    }

    async stopVentilation(unitId: string) {
      this.log(`[UnitRegistry] Stopping ventilation for ${unitId}`);
      const unit = this.units.get(unitId);
      if (!unit) throw new Error('Unit not found');
      if (unit.transport === 'cloud') return this.enqueueWrite(unit, () => this.cloudStopVentilation(unit));
      const writeOptions: WriteOptions = {
        maxSegments: BacnetEnums.MaxSegmentsAccepted.SEGMENTS_0,
        maxApdu: BacnetEnums.MaxApduLengthAccepted.OCTETS_1476,
        priority: DEFAULT_WRITE_PRIORITY,
      };

      return this.enqueueWrite(unit, () => this.applyStopVentilation(unit, writeOptions));
    }

    private async applyStopVentilation(unit: UnitState, writeOptions: WriteOptions) {
      for (const key of NEVER_BLOCK_KEYS) {
        unit.blockedWrites.delete(key);
      }

      const context = this.buildFanModeWriteContext(unit, STOP_WRITE_TAG, writeOptions);

      unit.deferredMode = undefined;
      unit.deferredSince = undefined;

      // STOP is not one of the fan modes the poll loop can resolve, so there is no
      // expected mode to reconcile against.
      unit.expectedMode = undefined;
      unit.expectedModeAt = undefined;
      unit.lastMismatchKey = undefined;

      const { rapidActive } = await this.prepareFireplaceTransition(
        unit, STOP_WRITE_TAG, (value) => this.writeFireplaceTrigger(context, value),
      );
      await this.exitLocalTemporaryModes(context, rapidActive, this.isCookerModeActive(unit));

      if (unit.blockedWrites.has(context.ventilationModeKey)) {
        throw new Error('Ventilation mode write blocked; cannot stop ventilation.');
      }

      // The ventilation mode register only takes effect while the comfort button is on.
      const previousComfort = unit.probeValues.get(context.comfortButtonKey);
      const comfortOk = await this.writeComfort(context, 1);
      if (!comfortOk) throw new Error('Failed to prepare unit for stop.');

      const stopped = await this.writeVentMode(
        context,
        VENTILATION_MODE_VALUES.STOP,
        { force: true },
      );
      if (!stopped) {
        // Comfort was switched on only to make the STOP write take. Leaving it on would
        // put an Away unit into Home, ventilating harder than before the failed stop.
        await this.restoreComfortAfterFailedStop(context, previousComfort);
        this.pollUnit(unit.unitId);
        throw new Error('Failed to stop ventilation.');
      }

      // The next queued write decides whether it has to leave STOP from the cached probe
      // values, and the poll below only refreshes them asynchronously — so record the
      // stopped state now, or a mode set within the poll interval silently no-ops.
      unit.probeValues.set(context.ventilationModeKey, VENTILATION_MODE_VALUES.STOP);
      unit.probeValues.set(OPERATION_MODE_KEY, OPERATION_MODE_VALUES.OFF);
      this.pollUnit(unit.unitId);
    }

    private async restoreComfortAfterFailedStop(
      context: FanModeWriteContext,
      previousComfort: number | undefined,
    ) {
      if (previousComfort === undefined) return;
      const restored = Math.round(previousComfort);
      if (restored === 1) return;
      await this.writeComfort(context, restored, { force: true });
    }

    private buildFanModeWriteContext(
      unit: UnitState,
      mode: string,
      writeOptions: WriteOptions,
    ): FanModeWriteContext {
      return {
        unit,
        mode,
        writeOptions,
        client: this.dependencies.getBacnetClient(unit.bacnetPort),
        ventilationModeKey: VENTILATION_MODE_KEY,
        comfortButtonKey: COMFORT_BUTTON_KEY,
      };
    }

    private readFireplaceRuntime(unit: UnitState) {
      return clamp(
        Math.round(unit.probeValues.get(FIREPLACE_RUNTIME_KEY) ?? DEFAULT_FIREPLACE_VENTILATION_MINUTES),
        1,
        360,
      );
    }

    private isCookerModeActive(unit: UnitState) {
      return Math.round(unit.probeValues.get(OPERATION_MODE_KEY) ?? NaN) === OPERATION_MODE_VALUES.COOKER_HOOD
        || this.hasPendingWriteValue(unit, COOKER_HOOD_KEY, COOKER_HOOD_ON);
    }

    private async readTemporaryVentilationPoints(unit: UnitState): Promise<Map<string, number>> {
      try {
        if (unit.transport === 'cloud') {
          return await this.readCloudPresentValues(unit, TEMPORARY_VENTILATION_POINTS, true);
        }
        const client = this.dependencies.getBacnetClient(unit.bacnetPort);
        try {
          return await this.readPresentValues(client, unit, TEMPORARY_VENTILATION_POINTS, false);
        } catch (error) {
          // A BACnet service error can reject the entire batch on some controllers.
          if (!/Class:\d+/.test(formatErrorMessage(error))) throw error;
          const reads = await Promise.allSettled(TEMPORARY_VENTILATION_POINTS.map(
            (object) => this.readPresentValue(client, unit, object),
          ));
          const values = new Map<string, number>();
          reads.forEach((read, index) => {
            if (read.status !== 'fulfilled') return;
            const { type, instance } = TEMPORARY_VENTILATION_POINTS[index];
            values.set(objectKey(type, instance), read.value);
          });
          return values;
        }
      } catch (error) {
        if (error instanceof AuthenticationError) throw error;
        this.log(`[UnitRegistry] Failed to read temporary ventilation state for ${unit.unitId}:`, error);
        return new Map();
      }
    }

    private async readSettledTemporaryVentilationPoints(
      unit: UnitState,
      recheckRapid: boolean,
      triggerPending = false,
    ) {
      let values = await this.readTemporaryVentilationPoints(unit);
      for (let recheck = 0; ; recheck++) {
        const trigger = values.get(FIREPLACE_TRIGGER_KEY);
        // Keep waiting if a read omits a trigger that was awaiting processing.
        if (trigger === TRIGGER_VALUE) triggerPending = true;
        if (trigger === FIREPLACE_TRIGGER_IDLE) triggerPending = false;
        const rapidActive = this.readTemporaryVentilationActive(
          values, RAPID_ACTIVE_KEY, OPERATION_MODE_VALUES.TEMPORARY_HIGH,
        );
        const rapidUnconfirmed = recheckRapid && rapidActive === undefined;
        if (recheck === FIREPLACE_TRIGGER_RECHECKS || (!triggerPending && !rapidUnconfirmed)) {
          return { values, triggerPending, rapidActive };
        }
        await new Promise((resolve) => setTimeout(resolve, FIREPLACE_TRIGGER_RECHECK_INTERVAL_MS));
        values = await this.readTemporaryVentilationPoints(unit);
      }
    }

    private readTemporaryVentilationActive(values: Map<string, number>, key: string, activeMode: number) {
      const active = values.get(key);
      if (active === 0 || active === 1) return active === 1;
      const operationMode = values.get(OPERATION_MODE_KEY);
      if (operationMode === undefined || !Number.isInteger(operationMode) || operationMode < 1) return undefined;
      return operationMode === activeMode;
    }

    private async prepareFireplaceTransition(
      unit: UnitState,
      targetMode: string,
      writeTrigger: (value: number) => Promise<boolean>,
    ) {
      const wantsFireplace = targetMode === 'fireplace';
      const recheckRapid = targetMode !== 'high' && this.isTemporaryRapidActive(unit);
      let state = await this.readSettledTemporaryVentilationPoints(unit, recheckRapid);
      let trigger = state.values.get(FIREPLACE_TRIGGER_KEY);
      let active = this.readTemporaryVentilationActive(
        state.values, FIREPLACE_ACTIVE_KEY, OPERATION_MODE_VALUES.FIREPLACE,
      );
      if (wantsFireplace && active === true) return { applyMode: false, rapidActive: false };
      if (wantsFireplace && recheckRapid && state.rapidActive === undefined) {
        throw new Error('Could not confirm temporary High state. Try again.');
      }

      const needsReset = state.triggerPending;
      if (needsReset) {
        if (await writeTrigger(FIREPLACE_TRIGGER_IDLE)) {
          state = await this.readSettledTemporaryVentilationPoints(unit, recheckRapid, true);
          trigger = state.values.get(FIREPLACE_TRIGGER_KEY);
          active = this.readTemporaryVentilationActive(
            state.values, FIREPLACE_ACTIVE_KEY, OPERATION_MODE_VALUES.FIREPLACE,
          );
        }
        if (trigger !== FIREPLACE_TRIGGER_IDLE) {
          if (wantsFireplace) throw new Error('Could not clear the fireplace trigger. Try again.');
          this.log(`[UnitRegistry] Could not clear the fireplace trigger for ${unit.unitId}.`);
        }
      }

      const canToggle = trigger === FIREPLACE_TRIGGER_IDLE || (!needsReset && trigger === undefined);
      if (wantsFireplace) {
        if (active === true) return { applyMode: false, rapidActive: false };
        if (active !== false || !canToggle) throw new Error('Could not confirm fireplace state. Try again.');
      } else if (active === true && canToggle) {
        await writeTrigger(TRIGGER_VALUE);
      }

      if (recheckRapid && state.rapidActive === undefined) {
        if (wantsFireplace) throw new Error('Could not confirm temporary High state. Try again.');
        this.log(`[UnitRegistry] Could not confirm temporary High cancellation for ${unit.unitId}.`);
      }

      return { applyMode: true, rapidActive: state.rapidActive === true };
    }

    private async exitLocalTemporaryModes(
      context: FanModeWriteContext,
      rapidActive: boolean,
      cookerActive: boolean,
    ) {
      if (context.mode !== 'fireplace' && context.mode !== 'high' && rapidActive) {
        await this.writeRapidTrigger(context, TRIGGER_VALUE);
      }
      if (context.mode !== 'cooker' && cookerActive) {
        await this.relinquishCookerHood(context);
      }
    }

    /**
     * Same rule as the polled state, applied to the cached probe values, to decide whether
     * a write has to leave STOP first.
     */
    private isVentilationStopped(unit: UnitState): boolean {
      return resolveVentilationStopped({
        ventilation_mode: unit.probeValues.get(VENTILATION_MODE_KEY) ?? NaN,
        operation_mode: unit.probeValues.get(OPERATION_MODE_KEY) ?? NaN,
      }) === true;
    }

    private async applyFanMode(unit: UnitState, mode: string, writeOptions: WriteOptions) {
      for (const key of NEVER_BLOCK_KEYS) {
        unit.blockedWrites.delete(key);
      }

      const context = this.buildFanModeWriteContext(unit, mode, writeOptions);
      if (mode !== 'fireplace') {
        unit.deferredMode = undefined;
        unit.deferredSince = undefined;
      }

      const { applyMode, rapidActive } = await this.prepareFireplaceTransition(
        unit, mode, (value) => this.writeFireplaceTrigger(context, value),
      );
      if (!applyMode) return;
      const cookerAlreadyActive = this.isCookerModeActive(unit);

      unit.expectedMode = mode;
      unit.expectedModeAt = Date.now();
      unit.lastMismatchKey = undefined;

      await this.exitLocalTemporaryModes(context, rapidActive, cookerAlreadyActive);

      // Away, cooker and fireplace never write the ventilation mode themselves, so a unit
      // sitting in STOP would keep both fans off while reporting the requested mode.
      if (mode !== 'home' && mode !== 'high' && this.isVentilationStopped(unit)) {
        this.log(`[UnitRegistry] Leaving STOP before applying '${mode}' for ${unit.unitId}`);
        await this.writeVentMode(
          context,
          mode === 'away' ? VENTILATION_MODE_VALUES.AWAY : VENTILATION_MODE_VALUES.HOME,
        );
      }

      switch (mode) {
        case 'home':
          await this.applyHomeMode(context);
          return;
        case 'away':
          await this.applyAwayMode(context);
          return;
        case 'high':
          await this.applyHighMode(context);
          return;
        case 'cooker':
          await this.applyCookerMode(context, cookerAlreadyActive);
          return;
        case 'fireplace':
          await this.applyFireplaceMode(context, this.readFireplaceRuntime(unit), rapidActive);
          return;
        default:
          this.log(`[UnitRegistry] Unsupported fan mode '${mode}' for ${unit.unitId}`);
      }
    }

    private shouldSkipWrite(unit: UnitState, key: string, current: number | undefined, desired: number) {
      if (current === undefined || !valuesMatch(current, desired)) return false;
      const lastWrite = unit.lastWriteValues.get(key);
      const lastPollAt = unit.lastPollAt ?? 0;
      if (!lastWrite) return true;
      if (lastWrite.at <= lastPollAt) return true;
      if (lastWrite.value === desired) return true;
      return false;
    }

    private buildWriteOptions(
      context: FanModeWriteContext,
      update: WriteUpdate,
    ): { maxSegments: number; maxApdu: number; priority?: number } {
      const options: { maxSegments: number; maxApdu: number; priority?: number } = {
        maxSegments: context.writeOptions.maxSegments,
        maxApdu: context.writeOptions.maxApdu,
      };
      if (update.priority !== null) {
        options.priority = update.priority ?? DEFAULT_WRITE_PRIORITY;
      }
      return options;
    }

    private handleWriteUpdateResult(
      unit: UnitState,
      writeKey: string,
      update: WriteUpdate,
      err: any,
    ): boolean {
      const now = Date.now();
      if (!err) {
        unit.lastWriteValues.set(writeKey, { value: update.value, at: now });
        this.log(
          '[UnitRegistry] Successfully wrote'
          + ` ${update.objectId.type}:${update.objectId.instance}`
          + ` to ${formatWriteValue(update.value)}`,
        );
        return true;
      }

      const message = String(err?.message || err);
      const errMatch = message.match(/Code:(\d+)/);
      const code = errMatch ? Number(errMatch[1]) : undefined;
      if (code === 37) {
        unit.lastWriteValues.set(writeKey, { value: update.value, at: now });
        if (update.value !== null) {
          unit.pendingWriteErrors.set(writeKey, { value: update.value, code });
        }
        this.log(
          `[UnitRegistry] Write returned Code:37 for ${writeKey};`
          + ' will verify on next poll.',
        );
        return true;
      }

      const unsupportedObject = code === 31
        || /(?:\bCode:31\b|\b1:31\b)/.test(message);
      if (unsupportedObject) {
        unit.lastWriteValues.set(writeKey, { value: update.value, at: now });
        if (NEVER_BLOCK_KEYS.has(writeKey)) {
          this.log(
            `[UnitRegistry] Write unsupported for ${writeKey},`
            + ' but will keep retrying.',
          );
        } else {
          unit.blockedWrites.add(writeKey);
          this.log(
            `[UnitRegistry] Disabling writes for ${writeKey}`
            + ' (unsupported object on unit).',
          );
        }
        return false;
      }

      if (message.includes('Code:40') || message.includes('Code:9')) {
        unit.lastWriteValues.set(writeKey, { value: update.value, at: now });
        if (NEVER_BLOCK_KEYS.has(writeKey)) {
          this.log(
            `[UnitRegistry] Write denied for ${writeKey},`
            + ' but will keep retrying.',
          );
        } else {
          unit.blockedWrites.add(writeKey);
          this.log(
            `[UnitRegistry] Disabling writes for ${writeKey}`
            + ' due to device error.',
          );
        }
      } else {
        this.error(
          '[UnitRegistry] Failed to write'
          + ` ${update.objectId.type}:${update.objectId.instance}`
          + ` to ${formatWriteValue(update.value)}`,
          err,
        );
      }
      return false;
    }

    private async writeUpdate(context: FanModeWriteContext, update: WriteUpdate) {
      const { unit } = context;
      const writeKey = objectKey(update.objectId.type, update.objectId.instance);
      if (unit.blockedWrites.has(writeKey)) {
        this.log(`[UnitRegistry] Skipping write ${writeKey} (write access denied previously)`);
        return false;
      }

      return new Promise<boolean>((resolve) => {
        let handled = false;
        const tm = setTimeout(() => {
          if (!handled) {
            handled = true;
            this.error(`[UnitRegistry] Timeout writing ${update.objectId.type}:${update.objectId.instance}`);
            resolve(false);
          }
        }, this.getWriteTimeoutMs());

        try {
          this.log(
            `[UnitRegistry] Writing ${update.objectId.type}:${update.objectId.instance}`
            + ` = ${formatWriteValue(update.value)}`,
          );
          const options = this.buildWriteOptions(context, update);
          const values = update.value === null
            ? [{ type: BacnetEnums.ApplicationTags.NULL, value: null }]
            : [{ type: update.tag, value: update.value }];

          context.client.writeProperty(
            unit.ip,
            update.objectId,
            PRESENT_VALUE_ID,
            values,
            options,
            (err: any) => {
              if (handled) return;
              handled = true;
              clearTimeout(tm);
              resolve(this.handleWriteUpdateResult(unit, writeKey, update, err));
            },
          );
        } catch (e) {
          if (!handled) {
            handled = true;
            clearTimeout(tm);
            this.error(
              `[UnitRegistry] Sync error writing ${update.objectId.type}:${update.objectId.instance}:`,
              e,
            );
            resolve(false);
          }
        }
      });
    }

    private async writeComfort(context: FanModeWriteContext, value: number, opts?: { force?: boolean }) {
      const current = context.unit.probeValues.get(context.comfortButtonKey);
      if (!opts?.force && this.shouldSkipWrite(context.unit, context.comfortButtonKey, current, value)) {
        this.log(`[UnitRegistry] Comfort button already ${value}, skipping write.`);
        return true;
      }
      return this.writeUpdate(context, {
        objectId: BACNET_OBJECTS.comfortButton,
        tag: BacnetEnums.ApplicationTags.ENUMERATED,
        value,
        priority: DEFAULT_WRITE_PRIORITY,
      });
    }

    private async writeVentMode(context: FanModeWriteContext, value: number, opts?: { force?: boolean }) {
      const current = context.unit.probeValues.get(context.ventilationModeKey);
      if (!opts?.force && this.shouldSkipWrite(context.unit, context.ventilationModeKey, current, value)) {
        this.log(`[UnitRegistry] Ventilation mode already ${value}, skipping write.`);
        return true;
      }
      const ok = await this.writeUpdate(context, {
        objectId: BACNET_OBJECTS.ventilationMode,
        tag: BacnetEnums.ApplicationTags.UNSIGNED_INTEGER,
        value,
        priority: DEFAULT_WRITE_PRIORITY,
      });
      if (ok) {
        context.unit.writeContext.set(context.ventilationModeKey, { value, mode: context.mode, at: Date.now() });
      }
      return ok;
    }

    private writeFireplaceTrigger(context: FanModeWriteContext, value: number) {
      return this.writeUpdate(context, {
        objectId: BACNET_OBJECTS.fireplaceVentilationTrigger,
        tag: BacnetEnums.ApplicationTags.UNSIGNED_INTEGER,
        value,
        priority: value === FIREPLACE_TRIGGER_IDLE ? BacnetEnums.ASN1_NO_PRIORITY : DEFAULT_WRITE_PRIORITY,
      });
    }

    private writeRapidTrigger(context: FanModeWriteContext, value: number) {
      return this.writeUpdate(context, {
        objectId: BACNET_OBJECTS.rapidVentilationTrigger,
        tag: BacnetEnums.ApplicationTags.UNSIGNED_INTEGER,
        value,
        priority: DEFAULT_WRITE_PRIORITY,
      });
    }

    private writeCookerHood(context: FanModeWriteContext, value: number) {
      return this.writeUpdate(context, {
        objectId: BACNET_OBJECTS.cookerHood,
        tag: BacnetEnums.ApplicationTags.ENUMERATED,
        value,
        priority: DEFAULT_WRITE_PRIORITY,
      });
    }

    private relinquishCookerHood(context: FanModeWriteContext) {
      return this.writeUpdate(context, {
        objectId: BACNET_OBJECTS.cookerHood,
        tag: BacnetEnums.ApplicationTags.ENUMERATED,
        value: null,
        priority: DEFAULT_WRITE_PRIORITY,
      });
    }

    private async applyHomeMode(context: FanModeWriteContext) {
      const comfortOk = await this.writeComfort(context, 1);
      if (comfortOk && !context.unit.blockedWrites.has(context.ventilationModeKey)) {
        await this.writeVentMode(context, VENTILATION_MODE_VALUES.HOME, { force: true });
      }
    }

    private async applyAwayMode(context: FanModeWriteContext) {
      await this.writeComfort(context, 0);
    }

    private async applyHighMode(context: FanModeWriteContext) {
      const comfortOk = await this.writeComfort(context, 1);
      if (context.unit.blockedWrites.has(context.ventilationModeKey)) {
        this.log('[UnitRegistry] Ventilation mode write blocked; cannot set high mode.');
        return;
      }
      if (comfortOk) {
        await this.writeVentMode(context, VENTILATION_MODE_VALUES.HIGH);
      }
    }

    private async applyCookerMode(
      context: FanModeWriteContext,
      cookerAlreadyActive: boolean,
    ) {
      if (!cookerAlreadyActive) {
        await this.writeCookerHood(context, COOKER_HOOD_ON);
      }
    }

    private async applyFireplaceMode(
      context: FanModeWriteContext,
      fireplaceRuntime: number,
      temporaryRapidActive: boolean,
    ) {
      const comfortState = context.unit.probeValues.get(context.comfortButtonKey);
      if (comfortState !== 1) {
        await this.writeComfort(context, 1);
      }
      await this.writeUpdate(context, {
        objectId: BACNET_OBJECTS.fireplaceVentilationRuntime,
        tag: BacnetEnums.ApplicationTags.UNSIGNED_INTEGER,
        value: fireplaceRuntime,
      });
      if (temporaryRapidActive) {
        await this.writeRapidTrigger(context, TRIGGER_VALUE);
      }
      await this.writeFireplaceTrigger(context, TRIGGER_VALUE);
    }

    private async readPresentValue(
      client: any,
      unit: UnitState,
      objectId: { type: number; instance: number },
    ): Promise<number> {
      const values = await this.readPresentValues(client, unit, [objectId]);
      return values.get(objectKey(objectId.type, objectId.instance)) as number;
    }

    private async readPresentValues(
      client: any,
      unit: UnitState,
      objectIds: Array<{ type: number; instance: number }>,
      requireAll = true,
    ): Promise<Map<string, number>> {
      return new Promise<Map<string, number>>((resolve, reject) => {
        let handled = false;
        const tm = setTimeout(() => {
          if (!handled) {
            handled = true;
            reject(new Error(`Timeout reading ${objectIds.map((obj) => `${obj.type}:${obj.instance}`).join(', ')}`));
          }
        }, 5000);

        const request = objectIds.map((objectId) => ({
          objectId,
          properties: [{ id: PRESENT_VALUE_ID }],
        }));

        try {
          client.readPropertyMultiple(unit.ip, request, (err: any, value: any) => {
            if (handled) return;
            handled = true;
            clearTimeout(tm);
            if (err) {
              reject(err);
              return;
            }

            let candidates: any[];
            if (Array.isArray(value)) candidates = value;
            else if (Array.isArray(value?.values)) candidates = value.values;
            else candidates = [value];

            const extracted = new Map<string, number>();
            for (const candidate of candidates) {
              const type = Number(candidate?.objectId?.type);
              const instance = Number(candidate?.objectId?.instance);
              if (!Number.isFinite(type) || !Number.isFinite(instance)) continue;
              const raw = this.extractNumericPresentValue(candidate);
              if (typeof raw === 'number' && !Number.isNaN(raw)) {
                extracted.set(objectKey(type, instance), raw);
              }
            }

            const missing = requireAll && objectIds.find(({ type, instance }) => (
              !extracted.has(objectKey(type, instance))
            ));
            if (missing) {
              reject(new Error(`Missing present value for ${missing.type}:${missing.instance}`));
              return;
            }
            resolve(extracted);
          });
        } catch (error) {
          if (handled) return;
          handled = true;
          clearTimeout(tm);
          reject(error);
        }
      });
    }

    private extractNumericPresentValue(value: any): number | undefined {
      const direct = this.extractValue(value);
      if (typeof direct === 'number' && !Number.isNaN(direct)) return direct;

      const tagged = value?.value?.[0]?.value;
      if (typeof tagged === 'number' && !Number.isNaN(tagged)) return tagged;

      return undefined;
    }

    private extractValue(obj: any): number | undefined {
      const value = obj?.values?.[0]?.value?.[0]?.value;
      return typeof value === 'number' && !Number.isNaN(value) ? value : undefined;
    }

    // -------------------------------------------------------------------
    // Cloud transport implementation
    // -------------------------------------------------------------------

    private cloudPollUnit(unit: UnitState): Promise<void> {
      if (!unit.cloud) return Promise.resolve();
      if (unit.pollInFlight) return unit.cloudPollPromise ?? Promise.resolve();
      unit.pollInFlight = true;
      const promise = this.executeCloudPoll(unit);
      unit.cloudPollPromise = promise;
      return promise;
    }

    private async executeCloudPoll(unit: UnitState) {
      if (!unit.cloud) return;

      const { plantId } = unit.cloud;

      const paths = POLL_REQUEST.map((req: any) => {
        const objId = req.objectId;
        return bacnetObjectToCloudPath(objId.type, objId.instance);
      }).filter((path) => !unit.unsupportedCloudPollPaths.has(path));

      if (paths.length === 0) {
        this.stopCloudPollingDueToNoSupportedDatapoints(unit);
        return;
      }

      let values: Record<string, any>;
      try {
        values = await this.readCloudPollDatapoints(unit, plantId, paths);
      } catch (err) {
        unit.pollInFlight = false;
        if (err instanceof AuthenticationError) {
          this.log(`[UnitRegistry] Cloud auth failed for ${unit.unitId}: ${(err as Error).message}`);
          unit.available = false;
          if (unit.pollInterval) {
            clearInterval(unit.pollInterval);
            unit.pollInterval = null;
          }
          for (const device of unit.devices) {
            this.logDetachedPromiseError(
              device.setUnavailable('Cloud authentication failed. Please repair the device.'),
              `[UnitRegistry] Failed to set device unavailable for ${unit.unitId}:`,
            );
          }
          return;
        }
        this.error(
          `[UnitRegistry] Cloud readDatapoints failed for ${unit.unitId}`
          + ` (plant ${plantId}, ${paths.length} datapoints): ${formatErrorMessage(err)}`,
          err,
        );
        this.handleCloudPollFailure(unit);
        return;
      }

      try {
        this.handlePollSuccess(unit);
        unit.lastPollAt = Date.now();
        const data = this.parseCloudPollValues(unit, values);
        this.distributeData(unit, data);
      } catch (e) {
        this.error(`[UnitRegistry] Cloud parse error for ${unit.unitId}:`, e);
      } finally {
        unit.pollInFlight = false;
      }
    }

    private stopCloudPollingDueToNoSupportedDatapoints(unit: UnitState) {
      unit.pollInFlight = false;
      unit.available = false;
      if (unit.pollInterval) {
        clearInterval(unit.pollInterval);
        unit.pollInterval = null;
      }
      this.error(
        `[UnitRegistry] Cloud poll stopped for ${unit.unitId}: no supported datapoints remain`,
      );
      for (const device of unit.devices) {
        this.logDetachedPromiseError(
          device.setUnavailable('Cloud polling stopped: no supported datapoints remain.'),
          `[UnitRegistry] Failed to set device unavailable for ${unit.unitId}:`,
        );
      }
    }

    private async readCloudPollDatapoints(
      unit: UnitState,
      plantId: string,
      paths: string[],
      depth = 0,
    ): Promise<Record<string, any>> {
      if (!unit.cloud) return {};
      const { client } = unit.cloud;
      if (paths.length > CLOUD_MAX_READ_DATAPOINTS_PER_REQUEST) {
        const midpoint = Math.floor(paths.length / 2);
        const firstHalf = await this.readCloudPollDatapoints(
          unit,
          plantId,
          paths.slice(0, midpoint),
          depth + 1,
        );
        const secondHalf = await this.readCloudPollDatapoints(
          unit,
          plantId,
          paths.slice(midpoint),
          depth + 1,
        );
        return { ...firstHalf, ...secondHalf };
      }
      try {
        return await client.readDatapoints(plantId, paths);
      } catch (err) {
        if (!(err instanceof HttpError) || err.status !== 404) {
          throw err;
        }
        if (paths.length === 1) {
          const [path] = paths;
          unit.unsupportedCloudPollPaths.add(path);
          this.error(
            `[UnitRegistry] Cloud datapoint ${formatCloudPathForLog(path)} returned 404`
            + ` for ${unit.unitId} (plant ${plantId}); excluding it from future polls`
            + ' until we have a cloud-compatible read path for it',
          );
          return {};
        }

        const midpoint = Math.floor(paths.length / 2);
        this.getLogger()?.info(
          'registry.cloud_poll.404_split',
          'Cloud poll read returned 404; splitting datapoint batch',
          {
            unitId: unit.unitId,
            plantId,
            depth,
            requestedDatapointCount: paths.length,
            requestedPointsSample: sampleCloudPathsForLog(paths),
            firstHalfCount: midpoint,
            secondHalfCount: paths.length - midpoint,
            firstHalfSample: sampleCloudPathsForLog(paths.slice(0, midpoint)),
            secondHalfSample: sampleCloudPathsForLog(paths.slice(midpoint)),
          },
        );
        const firstHalf = await this.readCloudPollDatapoints(
          unit,
          plantId,
          paths.slice(0, midpoint),
          depth + 1,
        );
        const secondHalf = await this.readCloudPollDatapoints(
          unit,
          plantId,
          paths.slice(midpoint),
          depth + 1,
        );
        return { ...firstHalf, ...secondHalf };
      }
    }

    private handleCloudPollFailure(unit: UnitState) {
      unit.consecutiveFailures++;
      if (unit.consecutiveFailures >= MAX_CLOUD_CONSECUTIVE_FAILURES && unit.available) {
        unit.available = false;
        this.log(
          `[UnitRegistry] Cloud unit ${unit.unitId} marked unavailable after`
          + ` ${unit.consecutiveFailures} consecutive failures`,
        );
        for (const device of unit.devices) {
          this.logDetachedPromiseError(
            device.setUnavailable('Cloud connection lost. Will retry automatically.'),
            `[UnitRegistry] Failed to set device unavailable for ${unit.unitId}:`,
          );
        }
      }
    }

    private parseCloudPollValues(
      unit: UnitState,
      values: Record<string, any>,
    ): Record<string, number> {
      const target: PollParseTarget = { data: {} };
      const { plantId } = unit.cloud!;

      for (const [fullPath, entry] of Object.entries(values)) {
        const pathPart = fullPath.startsWith(plantId)
          ? fullPath.slice(plantId.length)
          : fullPath;

        const hex = pathPart.replace(/^;1!/, '');
        if (hex.length < 9) continue;
        const objectType = parseInt(hex.substring(0, 3), 16);
        const instance = parseInt(hex.substring(3, 9), 16);

        const val = entry?.value?.value;
        if (typeof val !== 'number' || Number.isNaN(val)) continue;

        const key = objectKey(objectType, instance);
        const mapper = POLL_VALUE_MAPPINGS[key];
        if (mapper) mapper(val, target);
        unit.probeValues.set(key, val);
      }

      const extractTemp = selectExtractTemperature(target.extractTempPrimary, target.extractTempAlt);
      if (extractTemp !== undefined) {
        target.data['measure_temperature.extract'] = extractTemp;
      }
      return target.data;
    }

    private async cloudWriteDatapoint(
      unit: UnitState,
      objectId: { type: number; instance: number },
      value: number | string | null,
    ): Promise<boolean> {
      if (!unit.cloud) return false;
      const { plantId, client } = unit.cloud;
      const path = bacnetObjectToCloudPath(objectId.type, objectId.instance);

      try {
        const success = await client.writeDatapoint(plantId, path, value);
        if (!success) {
          this.error(
            `[UnitRegistry] Cloud writeDatapoint returned unsuccessful response for ${unit.unitId}`
            + ` (plant ${plantId}, path ${path}, value ${String(value)})`,
          );
        }
        return success;
      } catch (err) {
        if (err instanceof AuthenticationError) {
          throw err;
        }
        this.error(
          `[UnitRegistry] Cloud writeDatapoint failed for ${unit.unitId}`
          + ` (plant ${plantId}, path ${path}, value ${String(value)}): ${formatErrorMessage(err)}`,
          err,
        );
        return false;
      }
    }

    private async cloudWriteTemperatureSetpoint(
      unit: UnitState,
      mode: TargetTemperatureMode,
      setpoint: number,
    ) {
      const objectId = TARGET_TEMPERATURE_OBJECTS[mode];
      const normalizedSetpoint = normalizeTargetTemperature(setpoint);

      this.log(
        `[UnitRegistry] Cloud: writing ${mode} setpoint ${normalizedSetpoint}`
        + ` for ${unit.unitId}`,
      );

      const success = await this.cloudWriteDatapoint(unit, objectId, normalizedSetpoint);
      if (!success) throw new Error(`Failed to write ${mode} setpoint via cloud`);

      await this.cloudPollUnit(unit);
    }

    private async cloudResetFilterTimer(unit: UnitState) {
      this.log(`[UnitRegistry] Cloud: resetting filter timer for ${unit.unitId}`);
      const success = await this.cloudWriteDatapoint(
        unit,
        BACNET_OBJECTS.filterOperatingTime,
        0,
      );
      if (!success) throw new Error('Failed to reset filter timer via cloud');
      await this.cloudPollUnit(unit);
    }

    private async cloudSetFilterChangeInterval(unit: UnitState, requestedHours: number) {
      const intervalHours = this.normalizeFilterChangeIntervalHours(requestedHours);
      this.log(`[UnitRegistry] Cloud: setting filter change interval to ${intervalHours}h for ${unit.unitId}`);

      const success = await this.cloudWriteDatapoint(
        unit,
        FILTER_LIMIT_OBJECT,
        intervalHours,
      );
      if (!success) throw new Error('Failed to write filter change interval via cloud');

      const months = filterIntervalHoursToMonths(
        intervalHours,
        (message) => this.log(message),
      );
      for (const device of unit.devices) {
        this.updateDeviceSettings(device, {
          [FILTER_CHANGE_INTERVAL_MONTHS_SETTING]: months,
          [FILTER_CHANGE_INTERVAL_HOURS_LEGACY_SETTING]: intervalHours,
        }).catch((err) => {
          this.log(`[UnitRegistry] Failed to sync filter settings for ${unit.unitId}:`, err);
        });
      }

      await this.cloudPollUnit(unit);
    }

    private async cloudSetFireplaceVentilationDuration(
      unit: UnitState,
      requestedMinutes: number,
    ) {
      const durationMinutes = normalizeFireplaceDurationMinutes(requestedMinutes);
      this.log(`[UnitRegistry] Cloud: setting fireplace duration to ${durationMinutes} min for ${unit.unitId}`);

      const success = await this.cloudWriteDatapoint(
        unit,
        BACNET_OBJECTS.fireplaceVentilationRuntime,
        durationMinutes,
      );
      if (!success) throw new Error('Failed to write fireplace duration via cloud');

      for (const device of unit.devices) {
        this.updateDeviceSettings(device, {
          [FIREPLACE_DURATION_SETTING]: durationMinutes,
        }).catch((err) => {
          this.log(
            `[UnitRegistry] Failed to sync fireplace duration setting for ${unit.unitId}:`,
            err,
          );
        });
      }

      await this.cloudPollUnit(unit);
    }

    private async cloudSetRapidVentilationDuration(
      unit: UnitState,
      requestedMinutes: number,
    ) {
      const durationMinutes = normalizeHighDurationMinutes(requestedMinutes);
      this.log(`[UnitRegistry] Cloud: setting high duration to ${durationMinutes} min for ${unit.unitId}`);

      const success = await this.cloudWriteDatapoint(
        unit,
        BACNET_OBJECTS.rapidVentilationRuntime,
        durationMinutes,
      );
      if (!success) throw new Error('Failed to write high duration via cloud');

      for (const device of unit.devices) {
        this.updateDeviceSettings(device, {
          [HIGH_DURATION_SETTING]: durationMinutes,
        }).catch((err) => {
          this.log(
            `[UnitRegistry] Failed to sync high duration setting for ${unit.unitId}:`,
            err,
          );
        });
      }

      await this.cloudPollUnit(unit);
    }

    private async cloudActivateTemporaryHigh(unit: UnitState) {
      if (this.isTemporaryRapidActive(unit)) {
        this.log(`[UnitRegistry] Cloud: temporary high already active for ${unit.unitId}, skipping.`);
        return;
      }

      this.log(`[UnitRegistry] Cloud: activating temporary high for ${unit.unitId}`);
      // A stopped unit ignores the boost trigger, so leave STOP first.
      if (this.isVentilationStopped(unit)) {
        await this.cloudWriteDatapoint(
          unit, BACNET_OBJECTS.ventilationMode, VENTILATION_MODE_VALUES.HOME,
        );
      }

      const success = await this.cloudWriteDatapoint(
        unit,
        BACNET_OBJECTS.rapidVentilationTrigger,
        TRIGGER_VALUE,
      );
      if (!success) throw new Error('Failed to activate temporary high via cloud');

      await this.cloudPollUnit(unit);
    }

    private async cloudSetFanProfileMode(
      unit: UnitState,
      mode: FanProfileMode,
      requestedSupplyPercent: number,
      requestedExhaustPercent: number,
    ) {
      const supplyPercent = requestedSupplyPercent;
      const exhaustPercent = requestedExhaustPercent;
      if (!unit.cloud) throw new FanProfileError('The Flexit cloud connection is unavailable. Please try again.');
      const { client, plantId } = unit.cloud;
      const objects = FAN_PROFILE_OBJECTS[mode];
      const requested = { supply: supplyPercent, exhaust: exhaustPercent };
      const write = async (fan: FanProfileFan) => {
        const objectId = objects[fan];
        try {
          const ok = await client.writeDatapoint(
            plantId, bacnetObjectToCloudPath(objectId.type, objectId.instance), requested[fan],
          );
          if (!ok) {
            throw new FanProfileError(`Flexit cloud did not accept the ${FAN_MODE_LABELS[mode]} ${fan} setting.`);
          }
        } catch (error) {
          if (error instanceof HttpError) {
            throw new FanProfileError(
              `Flexit cloud rejected the ${FAN_MODE_LABELS[mode]} fan settings`
              + ` (HTTP ${error.status}: ${error.statusText}).`
              + ' Check the allowed fan-profile values and account access in Flexit GO.',
            );
          }
          throw error;
        }
      };
      try {
        await write('supply');
        await write('exhaust');
        await this.cloudPollUnit(unit);
        const [supply, exhaust] = await Promise.all((['supply', 'exhaust'] as const).map(async (fan) => {
          const value = await this.cloudReadNumericWithRetry(unit, {
            objectId: objects[fan],
            normalize: (raw) => readFanProfilePercent(raw, mode, fan),
            expectedValue: requested[fan],
            label: `${mode} ${fan} fan profile`,
            requireFreshRead: true,
          });
          if (value === undefined) {
            throw new FanProfileError(
              `Could not confirm the ${FAN_MODE_LABELS[mode]} ${fan} setting from Flexit cloud.`,
            );
          }
          return value;
        }));
        const actual = { supply, exhaust };
        await this.assertFanProfileApplied(unit, mode, requested, actual);
        await this.syncFanProfileSettingsAfterWrite(unit, mode, actual);
      } catch (error) {
        this.pollUnit(unit.unitId);
        if (error instanceof HttpError) {
          throw new FanProfileError(
            `The ${FAN_MODE_LABELS[mode]} fan settings were sent, but could not be confirmed`
            + ` (HTTP ${error.status}: ${error.statusText}).`
            + ' Check the saved fan-profile values in Flexit GO before retrying.',
          );
        }
        throw error;
      }
    }

    private async cloudWriteFireplaceMode(unit: UnitState, temporaryRapidActive: boolean) {
      const comfortState = unit.probeValues.get(COMFORT_BUTTON_KEY);
      if (comfortState !== 1) {
        await this.cloudWriteDatapoint(unit, BACNET_OBJECTS.comfortButton, 1);
      }
      await this.cloudWriteDatapoint(
        unit, BACNET_OBJECTS.fireplaceVentilationRuntime, this.readFireplaceRuntime(unit),
      );
      if (temporaryRapidActive) {
        await this.cloudWriteDatapoint(
          unit, BACNET_OBJECTS.rapidVentilationTrigger, TRIGGER_VALUE,
        );
      }
      await this.cloudWriteDatapoint(
        unit, BACNET_OBJECTS.fireplaceVentilationTrigger, TRIGGER_VALUE,
      );
    }

    private async cloudSetFanMode(unit: UnitState, mode: string) {
      this.log(`[UnitRegistry] Cloud: setting fan mode to '${mode}' for ${unit.unitId}`);

      // Cooker Hood is not controllable over the cloud transport. The ClimatixIC API
      // forbids relinquishing BV:402 (HTTP 403 at any priority), so once the point is
      // commanded the unit cannot be returned to the physical cooker-hood switch over
      // the cloud — it strands in cooker mode until a BACnet relinquish or power cycle.
      // The cloud driver therefore only *tracks* cooker (reported when the physical
      // switch activates it); it never actively enters or exits it. Full cooker control
      // lives in the BACnet driver, which can issue the relinquish on the LAN.
      if (mode === 'cooker') {
        this.log(
          '[UnitRegistry] Cloud: Cooker Hood cannot be set over the cloud connection'
          + ` (controlled by the physical cooker hood switch); ignoring request for ${unit.unitId}.`,
        );
        return;
      }

      if (mode !== 'fireplace') {
        unit.deferredMode = undefined;
        unit.deferredSince = undefined;
      }

      const { applyMode, rapidActive } = await this.prepareFireplaceTransition(
        unit, mode, (value) => this.cloudWriteDatapoint(unit, BACNET_OBJECTS.fireplaceVentilationTrigger, value),
      );
      if (!applyMode) return;

      unit.expectedMode = mode;
      unit.expectedModeAt = Date.now();
      unit.lastMismatchKey = undefined;

      if (mode !== 'fireplace' && mode !== 'high' && rapidActive) {
        await this.cloudWriteDatapoint(
          unit, BACNET_OBJECTS.rapidVentilationTrigger, TRIGGER_VALUE,
        );
      }

      // Away and fireplace never write the ventilation mode themselves, so a unit sitting
      // in STOP would keep both fans off while reporting the requested mode.
      if (mode !== 'home' && mode !== 'high' && this.isVentilationStopped(unit)) {
        this.log(`[UnitRegistry] Cloud: leaving STOP before applying '${mode}' for ${unit.unitId}`);
        await this.cloudWriteDatapoint(
          unit,
          BACNET_OBJECTS.ventilationMode,
          mode === 'away' ? VENTILATION_MODE_VALUES.AWAY : VENTILATION_MODE_VALUES.HOME,
        );
      }

      switch (mode) {
        case 'home':
          await this.cloudWriteDatapoint(unit, BACNET_OBJECTS.comfortButton, 1);
          await this.cloudWriteDatapoint(
            unit, BACNET_OBJECTS.ventilationMode, VENTILATION_MODE_VALUES.HOME,
          );
          break;
        case 'away':
          await this.cloudWriteDatapoint(unit, BACNET_OBJECTS.comfortButton, 0);
          break;
        case 'high':
          await this.cloudWriteDatapoint(unit, BACNET_OBJECTS.comfortButton, 1);
          await this.cloudWriteDatapoint(
            unit, BACNET_OBJECTS.ventilationMode, VENTILATION_MODE_VALUES.HIGH,
          );
          break;
        case 'fireplace':
          await this.cloudWriteFireplaceMode(unit, rapidActive);
          break;
        default:
          this.log(
            `[UnitRegistry] Unsupported cloud fan mode '${mode}' for ${unit.unitId}`,
          );
          return;
      }

      await this.cloudPollUnit(unit);
    }

    private async cloudStopVentilation(unit: UnitState) {
      this.log(`[UnitRegistry] Cloud: stopping ventilation for ${unit.unitId}`);

      unit.deferredMode = undefined;
      unit.deferredSince = undefined;
      unit.expectedMode = undefined;
      unit.expectedModeAt = undefined;
      unit.lastMismatchKey = undefined;

      const { rapidActive } = await this.prepareFireplaceTransition(
        unit, STOP_WRITE_TAG,
        (value) => this.cloudWriteDatapoint(unit, BACNET_OBJECTS.fireplaceVentilationTrigger, value),
      );
      if (rapidActive) {
        await this.cloudWriteDatapoint(
          unit, BACNET_OBJECTS.rapidVentilationTrigger, TRIGGER_VALUE,
        );
      }

      // The ventilation mode register only takes effect while the comfort button is on.
      const previousComfort = unit.probeValues.get(COMFORT_BUTTON_KEY);
      const comfortOk = await this.cloudWriteDatapoint(unit, BACNET_OBJECTS.comfortButton, 1);
      if (!comfortOk) throw new Error('Failed to prepare unit for stop via cloud');

      const stopped = await this.cloudWriteDatapoint(
        unit, BACNET_OBJECTS.ventilationMode, VENTILATION_MODE_VALUES.STOP,
      );
      if (!stopped) {
        // Comfort was switched on only to make the STOP write take. Leaving it on would
        // put an Away unit into Home, ventilating harder than before the failed stop.
        if (previousComfort !== undefined && Math.round(previousComfort) !== 1) {
          await this.cloudWriteDatapoint(
            unit, BACNET_OBJECTS.comfortButton, Math.round(previousComfort),
          );
        }
        await this.cloudPollUnit(unit);
        throw new Error('Failed to stop ventilation via cloud');
      }

      await this.cloudPollUnit(unit);
    }

    private async cloudSetHeatingCoilEnabled(unit: UnitState, enabled: boolean) {
      const state = enabled ? 'on' : 'off';
      this.log(`[UnitRegistry] Cloud: setting heating coil ${state} for ${unit.unitId}`);

      const success = await this.cloudWriteDatapoint(
        unit,
        BACNET_OBJECTS.heatingCoilEnable,
        enabled ? HEATING_COIL_ON : HEATING_COIL_OFF,
      );
      if (!success) throw new Error(`Failed to set heating coil ${state} via cloud`);

      await this.cloudPollUnit(unit);
    }
}

export const Registry = new UnitRegistry();
