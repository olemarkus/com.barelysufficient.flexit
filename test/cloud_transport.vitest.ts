import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import sinon from 'sinon';
import { sleep } from './test_utils.ts';

import { UnitRegistry } from '../lib/UnitRegistry.ts';
import {
  FlexitCloudClient,
  AuthenticationError,
  HttpError,
  bacnetObjectToCloudPath,
  cloudPathToBacnetObject,
} from '../lib/flexitCloudClient.ts';

const PLANT_ID = 'TEST_PLANT_001';
const UNIT_ID = PLANT_ID;

const FILTER_CHANGE_INTERVAL_HOURS_PER_MONTH = 732;
const DEFAULT_FAN_SETTINGS: Record<string, number> = {
  fan_profile_home_supply: 80,
  fan_profile_home_exhaust: 79,
  fan_profile_away_supply: 56,
  fan_profile_away_exhaust: 55,
  fan_profile_high_supply: 100,
  fan_profile_high_exhaust: 99,
  fan_profile_fireplace_supply: 90,
  fan_profile_fireplace_exhaust: 50,
  fan_profile_cooker_supply: 90,
  fan_profile_cooker_exhaust: 50,
};
const DEFAULT_TARGET_TEMPERATURE_SETTINGS: Record<string, number> = {
  target_temperature_home: 20,
  target_temperature_away: 18,
};
const DEFAULT_FREE_COOLING_SETTINGS = {
  free_cooling_enabled: false,
  free_cooling_extract_temp_setpoint: 22,
  free_cooling_outside_temp_limit: 18,
  free_cooling_min_on_time_seconds: 600,
};

// ---------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------

/**
 * Build a mock cloud sensor response in the format returned by the Flexit cloud API.
 */
function buildCloudSensorResponse(
  plantId: string,
  values: Array<{ type: number; instance: number; value: number }>,
): Record<string, any> {
  const result: Record<string, any> = {};
  for (const { type, instance, value } of values) {
    const path = bacnetObjectToCloudPath(type, instance);
    result[`${plantId}${path}`] = {
      value: {
        value,
        statusFlags: 0,
        reliability: 0,
        eventState: 0,
      },
    };
  }
  return result;
}

/** BACnet object type constants (matching bacstack enums). */
const OBJ = {
  ANALOG_INPUT: 0,
  ANALOG_OUTPUT: 1,
  ANALOG_VALUE: 2,
  BINARY_VALUE: 5,
  MULTI_STATE_VALUE: 19,
  POSITIVE_INTEGER_VALUE: 48,
};

/**
 * A standard set of sensor values simulating a Flexit unit in HOME mode.
 */
function defaultSensorValues(): Array<{ type: number; instance: number; value: number }> {
  return [
    // Temperatures
    { type: OBJ.ANALOG_VALUE, instance: 1994, value: 20 }, // home setpoint
    { type: OBJ.ANALOG_VALUE, instance: 1985, value: 18 }, // away setpoint
    { type: OBJ.ANALOG_INPUT, instance: 4, value: 21.5 }, // supply temp
    { type: OBJ.ANALOG_INPUT, instance: 1, value: 5.2 }, // outdoor temp
    { type: OBJ.ANALOG_INPUT, instance: 11, value: 22.0 }, // exhaust temp
    { type: OBJ.ANALOG_INPUT, instance: 59, value: 23.1 }, // extract temp primary
    { type: OBJ.ANALOG_INPUT, instance: 96, value: 45 }, // humidity
    { type: OBJ.ANALOG_VALUE, instance: 194, value: 0.5 }, // heater power (kW)
    { type: OBJ.BINARY_VALUE, instance: 445, value: 1 }, // heating coil on

    // Rotor speed percentage is separate from heater power and efficiency.
    { type: OBJ.ANALOG_OUTPUT, instance: 0, value: 6.25 },

    // Fan
    { type: OBJ.ANALOG_INPUT, instance: 5, value: 1200 }, // supply RPM
    { type: OBJ.ANALOG_INPUT, instance: 12, value: 1180 }, // extract RPM
    { type: OBJ.ANALOG_OUTPUT, instance: 3, value: 75 }, // supply fan %
    { type: OBJ.ANALOG_OUTPUT, instance: 4, value: 74 }, // extract fan %

    // Fan profiles
    { type: OBJ.ANALOG_VALUE, instance: 1836, value: 80 }, // home supply
    { type: OBJ.ANALOG_VALUE, instance: 1841, value: 79 }, // home exhaust
    { type: OBJ.ANALOG_VALUE, instance: 1837, value: 56 }, // away supply
    { type: OBJ.ANALOG_VALUE, instance: 1842, value: 55 }, // away exhaust
    { type: OBJ.ANALOG_VALUE, instance: 1835, value: 100 }, // high supply
    { type: OBJ.ANALOG_VALUE, instance: 1840, value: 99 }, // high exhaust
    { type: OBJ.ANALOG_VALUE, instance: 1838, value: 90 }, // fireplace supply
    { type: OBJ.ANALOG_VALUE, instance: 1843, value: 50 }, // fireplace exhaust
    { type: OBJ.ANALOG_VALUE, instance: 1839, value: 90 }, // cooker supply
    { type: OBJ.ANALOG_VALUE, instance: 1844, value: 50 }, // cooker exhaust

    // Filter
    { type: OBJ.ANALOG_VALUE, instance: 285, value: 1000 }, // operating time
    { type: OBJ.ANALOG_VALUE, instance: 286, value: 4392 }, // filter limit (6 months)

    // Mode
    { type: OBJ.BINARY_VALUE, instance: 50, value: 1 }, // comfort button (home)
    { type: OBJ.MULTI_STATE_VALUE, instance: 42, value: 3 }, // ventilation mode: HOME
    { type: OBJ.MULTI_STATE_VALUE, instance: 361, value: 3 }, // operation mode: HOME

    // Dehumidification
    { type: OBJ.ANALOG_VALUE, instance: 1870, value: 0 }, // dehumidification fan control
    { type: OBJ.BINARY_VALUE, instance: 653, value: 0 }, // dehumidification slope request
    { type: OBJ.BINARY_VALUE, instance: 478, value: 0 }, // free cooling enabled
    { type: OBJ.ANALOG_VALUE, instance: 1934, value: 18 }, // free cooling outside temp limit
    { type: OBJ.ANALOG_VALUE, instance: 2071, value: 22 }, // free cooling room setpoint
    { type: OBJ.POSITIVE_INTEGER_VALUE, instance: 296, value: 600 }, // free cooling minimum on-time
    { type: OBJ.MULTI_STATE_VALUE, instance: 19, value: 3 }, // actual ventilation mode

    // Fireplace / rapid
    { type: OBJ.POSITIVE_INTEGER_VALUE, instance: 270, value: 10 }, // fireplace runtime
    { type: OBJ.POSITIVE_INTEGER_VALUE, instance: 293, value: 10 }, // rapid/high runtime
    { type: OBJ.BINARY_VALUE, instance: 15, value: 0 }, // rapid active
    { type: OBJ.MULTI_STATE_VALUE, instance: 360, value: 1 }, // fireplace trigger
    { type: OBJ.BINARY_VALUE, instance: 400, value: 0 }, // fireplace state
    { type: OBJ.ANALOG_VALUE, instance: 2005, value: 0 }, // remaining temp vent
    { type: OBJ.ANALOG_VALUE, instance: 2031, value: 0 }, // rapid remaining
    { type: OBJ.ANALOG_VALUE, instance: 2038, value: 0 }, // fireplace remaining
    { type: OBJ.ANALOG_VALUE, instance: 2125, value: 0 }, // mode RF input
  ];
}

function makeMockCloudClient(options: {
  sensorValues?: Array<{ type: number; instance: number; value: number }>;
  writeSuccess?: boolean;
  authFails?: boolean;
  unsupportedReadPaths?: string[];
}) {
  const sensorValues = [...(options.sensorValues ?? defaultSensorValues())];
  const unsupportedReadPaths = new Set(options.unsupportedReadPaths ?? []);

  const updateSensorValue = (path: string, value: number | string | null) => {
    const { type, instance } = cloudPathToBacnetObject(path);
    const numericValue = value === null ? 0 : Number(value);
    const existing = sensorValues.find((entry) => entry.type === type && entry.instance === instance);
    if (existing) {
      existing.value = numericValue;
      return;
    }
    sensorValues.push({ type, instance, value: numericValue });
  };

  const client = {
    authenticate: sinon.stub(),
    findPlants: sinon.stub().resolves([
      {
        id: PLANT_ID, name: 'Test Plant', serialNumber: '123456', isOnline: true,
      },
    ]),
    readDatapoints: sinon.stub().callsFake(
      async (plantId: string, paths: string[]) => {
        if (paths.some((path) => unsupportedReadPaths.has(path))) {
          throw new HttpError(404, 'Not Found');
        }
        return buildCloudSensorResponse(plantId, sensorValues);
      },
    ),
    writeDatapoint: sinon.stub().callsFake(async (_plantId: string, path: string, value: number | string | null) => {
      const success = options.writeSuccess ?? true;
      if (success) updateSensorValue(path, value);
      return success;
    }),
    hasValidToken: sinon.stub().returns(true),
    restoreToken: sinon.stub(),
    getToken: sinon.stub().returns(null),
    destroy: sinon.stub(),
  };

  if (options.authFails) {
    client.authenticate.rejects(new Error('Authentication failed'));
  } else {
    client.authenticate.resolves({
      accessToken: 'test-token',
      expiresAt: Date.now() + 86_400_000,
    });
  }

  return client;
}

function makeMockDevice(filterIntervalHours: number = 4392) {
  let currentFilterIntervalHours = filterIntervalHours;
  let currentFilterIntervalMonths = Math.max(
    1,
    Math.round(filterIntervalHours / FILTER_CHANGE_INTERVAL_HOURS_PER_MONTH),
  );
  let currentFireplaceDurationMinutes = 10;
  const currentFanSettings = { ...DEFAULT_FAN_SETTINGS };
  const currentTargetTemperatureSettings = { ...DEFAULT_TARGET_TEMPERATURE_SETTINGS };
  const currentFreeCoolingSettings = { ...DEFAULT_FREE_COOLING_SETTINGS };
  const getSetting = sinon.stub();
  getSetting.withArgs('plantId').returns(PLANT_ID);
  getSetting.withArgs('filter_change_interval_hours').callsFake(() => currentFilterIntervalHours);
  getSetting.withArgs('filter_change_interval_months').callsFake(() => currentFilterIntervalMonths);
  getSetting.withArgs('fireplace_duration_minutes').callsFake(() => currentFireplaceDurationMinutes);
  getSetting.callsFake((key: string) => {
    if (Object.prototype.hasOwnProperty.call(currentFanSettings, key)) return currentFanSettings[key];
    if (Object.prototype.hasOwnProperty.call(currentTargetTemperatureSettings, key)) {
      return currentTargetTemperatureSettings[key];
    }
    if (Object.prototype.hasOwnProperty.call(currentFreeCoolingSettings, key)) {
      return currentFreeCoolingSettings[key as keyof typeof currentFreeCoolingSettings];
    }
    return undefined;
  });

  const setSettings = sinon.stub().callsFake(async (settings: Record<string, any>) => {
    const nextHours = settings?.filter_change_interval_hours;
    const nextMonths = settings?.filter_change_interval_months;
    if (typeof nextHours === 'number' && Number.isFinite(nextHours)) {
      currentFilterIntervalHours = nextHours;
      currentFilterIntervalMonths = Math.max(
        1,
        Math.round(nextHours / FILTER_CHANGE_INTERVAL_HOURS_PER_MONTH),
      );
    }
    if (typeof nextMonths === 'number' && Number.isFinite(nextMonths)) {
      currentFilterIntervalMonths = nextMonths;
    }
    const nextFireplace = settings?.fireplace_duration_minutes;
    if (typeof nextFireplace === 'number') currentFireplaceDurationMinutes = nextFireplace;
    for (const [key, value] of Object.entries(settings)) {
      if (Object.prototype.hasOwnProperty.call(currentFanSettings, key)) {
        currentFanSettings[key] = value as number;
      }
      if (Object.prototype.hasOwnProperty.call(currentTargetTemperatureSettings, key)) {
        currentTargetTemperatureSettings[key] = value as number;
      }
      if (Object.prototype.hasOwnProperty.call(currentFreeCoolingSettings, key)) {
        (currentFreeCoolingSettings as Record<string, unknown>)[key] = value;
      }
    }
  });

  const capabilityValues: Record<string, any> = {};

  return {
    device: {
      getData: () => ({ unitId: UNIT_ID }),
      getSetting,
      setSettings,
      applyRegistrySettings: setSettings,
      setCapabilityValue: sinon.stub().callsFake(async (cap: string, value: any) => {
        capabilityValues[cap] = value;
      }),
      setAvailable: sinon.stub().resolves(),
      setUnavailable: sinon.stub().resolves(),
      log: sinon.stub(),
      error: sinon.stub(),
    },
    capabilityValues,
    getSetting,
    setSettings,
  };
}

// ---------------------------------------------------------------
// Tests
// ---------------------------------------------------------------

describe('Cloud transport – path encoding', () => {
  it('encodes AI:1 correctly', () => {
    expect(bacnetObjectToCloudPath(0, 1)).toBe(';1!000000001000055');
  });

  it('encodes AV:1994 correctly', () => {
    expect(bacnetObjectToCloudPath(2, 1994)).toBe(';1!0020007CA000055');
  });

  it('encodes BV:445 correctly', () => {
    expect(bacnetObjectToCloudPath(5, 445)).toBe(';1!0050001BD000055');
  });

  it('encodes MSV:361 correctly', () => {
    expect(bacnetObjectToCloudPath(19, 361)).toBe(';1!013000169000055');
  });

  it('encodes PIV:270 correctly', () => {
    expect(bacnetObjectToCloudPath(48, 270)).toBe(';1!03000010E000055');
  });

  it('decodes cloud path to BACnet object', () => {
    const result = cloudPathToBacnetObject(';1!0020007CA000055');
    expect(result).toEqual({ type: 2, instance: 1994 });
  });

  it('round-trips encode/decode', () => {
    const cases = [
      { type: 0, instance: 1 },
      { type: 2, instance: 1994 },
      { type: 5, instance: 445 },
      { type: 19, instance: 361 },
      { type: 48, instance: 270 },
    ];
    for (const { type, instance } of cases) {
      const path = bacnetObjectToCloudPath(type, instance);
      const decoded = cloudPathToBacnetObject(path);
      expect(decoded).toEqual({ type, instance });
    }
  });
});

describe('Cloud transport – UnitRegistry integration', () => {
  let registry: InstanceType<typeof UnitRegistry>;
  let mockClient: ReturnType<typeof makeMockCloudClient>;
  let mock: ReturnType<typeof makeMockDevice>;

  beforeEach(() => {
    registry = new UnitRegistry({
      // Provide dummy BACnet deps so constructor doesn't fail
      getBacnetClient: () => ({}),
      discoverFlexitUnits: async () => [],
    });
    registry.setLogger({
      log: () => {},
      error: () => {},
      warn: () => {},
    });

    mockClient = makeMockCloudClient({});
    mock = makeMockDevice();
  });

  afterEach(() => {
    registry.destroy();
  });

  it('registers a cloud unit and starts polling', async () => {
    registry.registerCloud(UNIT_ID, mock.device, {
      plantId: PLANT_ID,
      client: mockClient,
    });

    // Wait for async cloud poll to complete
    await sleep(100);

    expect(mockClient.readDatapoints.callCount).to.be.greaterThanOrEqual(1);
  });

  it('chunks oversized cloud poll reads before sending requests', async () => {
    registry.registerCloud(UNIT_ID, mock.device, {
      plantId: PLANT_ID,
      client: mockClient,
    });

    await sleep(100);

    expect(mockClient.readDatapoints.callCount).toBeGreaterThanOrEqual(2);
    const requestedBatchSizes = mockClient.readDatapoints.getCalls().map((call: any) => call.args[1].length);
    expect(requestedBatchSizes.every((size: number) => size <= 24)).toBe(true);
  });

  it('excludes unsupported cloud datapoints after a 404 and continues polling', async () => {
    const unsupportedPath = bacnetObjectToCloudPath(48, 318);
    const partiallySupportedClient = makeMockCloudClient({
      unsupportedReadPaths: [unsupportedPath],
    });

    registry.registerCloud(UNIT_ID, mock.device, {
      plantId: PLANT_ID,
      client: partiallySupportedClient,
    });
    await sleep(100);

    const unit = (registry as any).units.get(UNIT_ID);
    expect(unit.unsupportedCloudPollPaths.has(unsupportedPath)).toBe(true);
    expect(unit.consecutiveFailures).toBe(0);
    expect(mock.device.setUnavailable.called).toBe(false);
    expect(mock.device.setCapabilityValue.called).toBe(true);

    partiallySupportedClient.readDatapoints.resetHistory();
    (registry as any).pollUnit(UNIT_ID);
    await sleep(100);

    expect(partiallySupportedClient.readDatapoints.called).toBe(true);
    const requestedPaths = partiallySupportedClient.readDatapoints.firstCall.args[1];
    expect(requestedPaths).not.toContain(unsupportedPath);
    expect(unit.pollInterval).not.toBe(null);
  });

  it('populates capabilities from cloud poll', async () => {
    registry.registerCloud(UNIT_ID, mock.device, {
      plantId: PLANT_ID,
      client: mockClient,
    });

    await sleep(100);

    // Check that capabilities were set
    expect(mock.device.setCapabilityValue.called).toBe(true);
    expect(mock.capabilityValues['measure_temperature']).toBe(21.5);
    expect(mock.capabilityValues['measure_temperature.supply']).toBe(21.5);
    expect(mock.capabilityValues['measure_temperature.outdoor']).toBe(5.2);
    expect(mock.capabilityValues['measure_temperature.exhaust']).toBe(22.0);
    expect(mock.capabilityValues['measure_temperature.extract']).toBe(23.1);
    expect(mock.capabilityValues['measure_humidity']).toBe(45);
    expect(mock.capabilityValues['measure_heat_exchanger_speed_percent']).toBe(6.25);
    expect(mock.capabilityValues['measure_motor_rpm']).toBe(1200);
    expect(mock.capabilityValues['measure_motor_rpm.extract']).toBe(1180);
    expect(mock.capabilityValues['measure_fan_speed_percent']).toBe(75);
    expect(mock.capabilityValues['measure_fan_speed_percent.extract']).toBe(74);
    expect(mock.capabilityValues['target_temperature']).toBe(20);
    expect(mock.capabilityValues['fan_mode']).toBe('home');
    expect(mock.capabilityValues['free_cooling_active']).toBe(false);
    // heater power is value * 1000 (kW -> W)
    expect(mock.capabilityValues['measure_power']).toBe(500);
  });

  it.each([0, 6.25, 100])('reports heat exchanger speed %s as a percentage via cloud', async (speed) => {
    const sensorValues = defaultSensorValues();
    sensorValues.find((entry) => entry.type === OBJ.ANALOG_OUTPUT && entry.instance === 0)!.value = speed;
    mockClient = makeMockCloudClient({ sensorValues });
    registry.registerCloud(UNIT_ID, mock.device, { plantId: PLANT_ID, client: mockClient });
    await sleep(50);

    expect(mock.capabilityValues['measure_heat_exchanger_speed_percent']).toBe(speed);
    const paths = mockClient.readDatapoints.getCalls().flatMap((call) => call.args[1]);
    expect(paths).toContain(bacnetObjectToCloudPath(OBJ.ANALOG_OUTPUT, 0));
    expect(mockClient.writeDatapoint.called).toBe(false);
  });

  it.each([
    { paths: [bacnetObjectToCloudPath(OBJ.ANALOG_OUTPUT, 0)] },
    { paths: [bacnetObjectToCloudPath(OBJ.ANALOG_OUTPUT, 0), bacnetObjectToCloudPath(OBJ.ANALOG_INPUT, 5)] },
  ])('continues cloud polling without inventing rotor speed with unsupported paths $paths', async ({ paths }) => {
    mockClient = makeMockCloudClient({
      sensorValues: defaultSensorValues().filter((entry) => (
        entry.type !== OBJ.ANALOG_OUTPUT || entry.instance !== 0
      )),
      unsupportedReadPaths: paths,
    });
    registry.registerCloud(UNIT_ID, mock.device, { plantId: PLANT_ID, client: mockClient });
    await sleep(100);

    const unit = (registry as any).units.get(UNIT_ID);
    expect(paths.every((path) => unit.unsupportedCloudPollPaths.has(path))).toBe(true);
    expect(unit.consecutiveFailures).toBe(0);
    expect(mock.capabilityValues['measure_heat_exchanger_speed_percent']).toBe(undefined);
    expect(mock.capabilityValues.measure_temperature).toBe(21.5);
    expect(mock.device.setUnavailable.called).toBe(false);
  });

  it('writes temperature setpoint via cloud', async () => {
    registry.registerCloud(UNIT_ID, mock.device, {
      plantId: PLANT_ID,
      client: mockClient,
    });
    await sleep(50);

    await registry.writeSetpoint(UNIT_ID, 22);

    expect(mockClient.writeDatapoint.called).toBe(true);
    const [plantId, path, value] = mockClient.writeDatapoint.firstCall.args;
    expect(plantId).toBe(PLANT_ID);
    // Should write to home setpoint (AV:1994) since mode is HOME
    expect(path).toBe(bacnetObjectToCloudPath(2, 1994));
    expect(value).toBe(22);
  });

  it('writes fan mode via cloud', async () => {
    registry.registerCloud(UNIT_ID, mock.device, {
      plantId: PLANT_ID,
      client: mockClient,
    });
    await sleep(50);

    await registry.setFanMode(UNIT_ID, 'away');

    expect(mockClient.writeDatapoint.called).toBe(true);
    const [plantId, path, value] = mockClient.writeDatapoint.firstCall.args;
    expect(plantId).toBe(PLANT_ID);
    // away mode writes to comfort button (BV:50) = 0
    expect(path).toBe(bacnetObjectToCloudPath(5, 50));
    expect(value).toBe(0);
  });

  it('writes fan mode home via cloud', async () => {
    registry.registerCloud(UNIT_ID, mock.device, {
      plantId: PLANT_ID,
      client: mockClient,
    });
    await sleep(50);

    await registry.setFanMode(UNIT_ID, 'home');

    // home mode first sets comfort button (BV:50) = 1, then ventilation mode (MSV:42) = 3
    const calls = mockClient.writeDatapoint.getCalls();
    const comfortCall = calls.find(
      (c: any) => c.args[1] === bacnetObjectToCloudPath(5, 50) && c.args[2] === 1,
    );
    const ventCall = calls.find(
      (c: any) => c.args[1] === bacnetObjectToCloudPath(19, 42) && c.args[2] === 3,
    );
    expect(comfortCall).not.toBe(undefined);
    expect(ventCall).not.toBe(undefined);
  });

  it('stops ventilation via cloud by writing STOP to the ventilation mode', async () => {
    registry.registerCloud(UNIT_ID, mock.device, {
      plantId: PLANT_ID,
      client: mockClient,
    });
    await sleep(50);

    await registry.stopVentilation(UNIT_ID);

    // The ventilation mode register only takes effect while the comfort button is on.
    const calls = mockClient.writeDatapoint.getCalls();
    const comfortCall = calls.find(
      (c: any) => c.args[1] === bacnetObjectToCloudPath(5, 50) && c.args[2] === 1,
    );
    const stopCall = calls.find(
      (c: any) => c.args[1] === bacnetObjectToCloudPath(19, 42) && c.args[2] === 1,
    );
    expect(comfortCall).not.toBe(undefined);
    expect(stopCall).not.toBe(undefined);
    expect(comfortCall.calledBefore(stopCall)).toBe(true);
  });

  it('surfaces a cloud stop that cannot prepare the unit as an error', async () => {
    const failingClient = makeMockCloudClient({ writeSuccess: false });
    registry.registerCloud(UNIT_ID, mock.device, {
      plantId: PLANT_ID,
      client: failingClient,
    });
    await sleep(50);

    await expect(registry.stopVentilation(UNIT_ID)).rejects.toThrow(/prepare unit for stop/);
  });

  it('restores the comfort button when the cloud stop write fails', async () => {
    const ventilationModePath = bacnetObjectToCloudPath(19, 42);
    const comfortPath = bacnetObjectToCloudPath(5, 50);
    const originalWrite = mockClient.writeDatapoint;
    mockClient.writeDatapoint = sinon.stub().callsFake(
      async (plantId: string, path: string, value: number | string | null) => {
        if (path === ventilationModePath) return false;
        return originalWrite(plantId, path, value);
      },
    );

    registry.registerCloud(UNIT_ID, mock.device, {
      plantId: PLANT_ID,
      client: mockClient,
    });
    await sleep(50);
    // Away: the comfort button is off, and stopping switches it on to reach MSV:42.
    await registry.setFanMode(UNIT_ID, 'away');
    mockClient.writeDatapoint.resetHistory();

    await expect(registry.stopVentilation(UNIT_ID)).rejects.toThrow(/Failed to stop ventilation/);

    // Leaving comfort on would have moved an Away unit into Home.
    const comfortWrites = mockClient.writeDatapoint.getCalls()
      .filter((c: any) => c.args[1] === comfortPath)
      .map((c: any) => c.args[2]);
    expect(comfortWrites).toEqual([1, 0]);
  });

  it('leaves stop before writing away mode via cloud', async () => {
    registry.registerCloud(UNIT_ID, mock.device, {
      plantId: PLANT_ID,
      client: mockClient,
    });
    await sleep(50);

    await registry.stopVentilation(UNIT_ID);
    mockClient.writeDatapoint.resetHistory();

    await registry.setFanMode(UNIT_ID, 'away');

    // Away only writes the comfort button, so the ventilation mode has to leave STOP first.
    const calls = mockClient.writeDatapoint.getCalls();
    const leaveStopCall = calls.find(
      (c: any) => c.args[1] === bacnetObjectToCloudPath(19, 42) && c.args[2] === 2,
    );
    const comfortCall = calls.find(
      (c: any) => c.args[1] === bacnetObjectToCloudPath(5, 50) && c.args[2] === 0,
    );
    expect(leaveStopCall).not.toBe(undefined);
    expect(comfortCall).not.toBe(undefined);
  });

  it('activates temporary high via cloud by triggering the rapid ventilation object', async () => {
    registry.registerCloud(UNIT_ID, mock.device, {
      plantId: PLANT_ID,
      client: mockClient,
    });
    await sleep(50);

    await registry.activateTemporaryHigh(UNIT_ID);

    const triggerCall = mockClient.writeDatapoint.getCalls().find(
      (c: any) => c.args[1] === bacnetObjectToCloudPath(19, 357) && c.args[2] === 2,
    );
    expect(triggerCall).not.toBe(undefined);
  });

  it('leaves a running temporary high untouched via cloud', async () => {
    const sensorValues = defaultSensorValues().map((entry) => ({ ...entry }));
    const operationMode = sensorValues.find((entry) => entry.type === OBJ.MULTI_STATE_VALUE && entry.instance === 361);
    if (!operationMode) {
      throw new Error('Expected operation mode sensor value for temporary high skip test');
    }
    operationMode.value = 7; // TEMPORARY_HIGH already active

    mockClient = makeMockCloudClient({ sensorValues });
    registry.registerCloud(UNIT_ID, mock.device, {
      plantId: PLANT_ID,
      client: mockClient,
    });
    await sleep(50);

    await registry.activateTemporaryHigh(UNIT_ID);

    const triggerCall = mockClient.writeDatapoint.getCalls().find(
      (c: any) => c.args[1] === bacnetObjectToCloudPath(19, 357) && c.args[2] === 2,
    );
    expect(triggerCall).toBe(undefined);
  });

  it('cancels fireplace before writing home mode via cloud', async () => {
    const sensorValues = defaultSensorValues().map((entry) => ({ ...entry }));
    const ventilationMode = sensorValues.find((entry) => entry.type === OBJ.MULTI_STATE_VALUE && entry.instance === 42);
    const operationMode = sensorValues.find((entry) => entry.type === OBJ.MULTI_STATE_VALUE && entry.instance === 361);
    const fireplaceState = sensorValues.find((entry) => entry.type === OBJ.BINARY_VALUE && entry.instance === 400);
    const remainingTempVent = sensorValues.find((entry) => entry.type === OBJ.ANALOG_VALUE && entry.instance === 2005);
    if (!ventilationMode || !operationMode || !fireplaceState || !remainingTempVent) {
      throw new Error('Expected default sensor values for temp ventilation reset test');
    }

    ventilationMode.value = 4;
    operationMode.value = 6;
    fireplaceState.value = 1;
    remainingTempVent.value = 12;

    mockClient = makeMockCloudClient({ sensorValues });
    registry.registerCloud(UNIT_ID, mock.device, {
      plantId: PLANT_ID,
      client: mockClient,
    });
    await sleep(50);

    await registry.setFanMode(UNIT_ID, 'home');

    const calls = mockClient.writeDatapoint.getCalls();
    const ventCall = calls.find(
      (c: any) => c.args[1] === bacnetObjectToCloudPath(19, 42) && c.args[2] === 3,
    );
    const rapidTriggerCall = calls.find(
      (c: any) => c.args[1] === bacnetObjectToCloudPath(19, 357) && c.args[2] === 2,
    );
    const fireplaceTriggerCall = calls.find(
      (c: any) => c.args[1] === bacnetObjectToCloudPath(19, 360) && c.args[2] === 2,
    );
    const resetTempVentCall = calls.find(
      (c: any) => c.args[1] === bacnetObjectToCloudPath(5, 452),
    );

    expect(fireplaceTriggerCall).not.toBe(undefined);
    expect(ventCall).not.toBe(undefined);
    expect(rapidTriggerCall).toBe(undefined);
    expect(resetTempVentCall).toBe(undefined);
  });

  it('sets High without toggling Fireplace after it has already ended', async () => {
    const sensorValues = defaultSensorValues();
    const active = sensorValues.find(({ type, instance }) => type === OBJ.BINARY_VALUE && instance === 400)!;
    const mode = sensorValues.find(({ type, instance }) => type === OBJ.MULTI_STATE_VALUE && instance === 361)!;
    active.value = 1;
    mode.value = 6;
    mockClient = makeMockCloudClient({ sensorValues });
    registry.registerCloud(UNIT_ID, mock.device, { plantId: PLANT_ID, client: mockClient });
    await sleep(50);

    active.value = 0;
    // The operation mode can still say Fireplace briefly after the active flag clears.
    await registry.setFanMode(UNIT_ID, 'high');

    expect(mockClient.writeDatapoint.calledWith(PLANT_ID, bacnetObjectToCloudPath(19, 360))).toBe(false);
    expect(mockClient.writeDatapoint.calledWith(PLANT_ID, bacnetObjectToCloudPath(19, 42), 4)).toBe(true);
  });

  it.each([
    ['trigger', OBJ.MULTI_STATE_VALUE, 360],
    ['active flag', OBJ.BINARY_VALUE, 400],
  ])('cancels active Fireplace when the cloud omits the %s', async (_point, type, instance) => {
    const sensorValues = defaultSensorValues();
    const active = sensorValues.find((entry) => entry.type === OBJ.BINARY_VALUE && entry.instance === 400)!;
    const mode = sensorValues.find((entry) => entry.type === OBJ.MULTI_STATE_VALUE && entry.instance === 361)!;
    active.value = 1;
    mode.value = 6;
    mockClient = makeMockCloudClient({
      sensorValues,
      unsupportedReadPaths: [bacnetObjectToCloudPath(type, instance)],
    });
    registry.registerCloud(UNIT_ID, mock.device, { plantId: PLANT_ID, client: mockClient });

    await registry.setFanMode(UNIT_ID, 'home');

    const triggerPath = bacnetObjectToCloudPath(19, 360);
    const triggerWrites = mockClient.writeDatapoint.getCalls().filter(({ args }) => args[1] === triggerPath);
    expect(triggerWrites.map(({ args }) => args[2])).toEqual([2]);
    expect(mockClient.writeDatapoint.calledWith(PLANT_ID, bacnetObjectToCloudPath(19, 42), 3)).toBe(true);
  });

  it('keeps High and Stop available when fireplace activity cannot be read', async () => {
    const triggerPath = bacnetObjectToCloudPath(19, 360);
    mockClient = makeMockCloudClient({
      unsupportedReadPaths: [
        triggerPath,
        bacnetObjectToCloudPath(5, 400),
        bacnetObjectToCloudPath(19, 361),
      ],
    });
    registry.registerCloud(UNIT_ID, mock.device, { plantId: PLANT_ID, client: mockClient });

    await registry.setFanMode(UNIT_ID, 'high');
    await registry.stopVentilation(UNIT_ID);
    await expect(registry.setFanMode(UNIT_ID, 'fireplace')).rejects.toThrow('Could not confirm fireplace state');

    const ventModePath = bacnetObjectToCloudPath(19, 42);
    expect(mockClient.writeDatapoint.calledWith(PLANT_ID, ventModePath, 4)).toBe(true);
    expect(mockClient.writeDatapoint.calledWith(PLANT_ID, ventModePath, 1)).toBe(true);
    expect(mockClient.writeDatapoint.calledWith(PLANT_ID, triggerPath)).toBe(false);
  });

  it('waits for a pending Fireplace trigger before handling an overlapping cloud request', async () => {
    const sensorValues = defaultSensorValues();
    const trigger = sensorValues.find(({ type, instance }) => type === OBJ.MULTI_STATE_VALUE && instance === 360)!;
    const active = sensorValues.find(({ type, instance }) => type === OBJ.BINARY_VALUE && instance === 400)!;
    const mode = sensorValues.find(({ type, instance }) => type === OBJ.MULTI_STATE_VALUE && instance === 361)!;
    const triggerPath = bacnetObjectToCloudPath(19, 360);
    mockClient = makeMockCloudClient({ sensorValues });
    mockClient.readDatapoints.callsFake(async (plantId: string, paths: string[]) => {
      const response = buildCloudSensorResponse(plantId, sensorValues);
      if (trigger.value === 2 && paths.length === 4 && paths.includes(triggerPath)) {
        // The first command has returned, but the controller is still processing the trigger.
        // The next read observes the completed transition.
        trigger.value = 1;
        active.value = 1;
        mode.value = 6;
      }
      return response;
    });
    registry.registerCloud(UNIT_ID, mock.device, { plantId: PLANT_ID, client: mockClient });
    await sleep(50);

    await Promise.all([
      registry.setFanMode(UNIT_ID, 'fireplace'),
      registry.setFanMode(UNIT_ID, 'fireplace'),
    ]);

    const triggerWrites = mockClient.writeDatapoint.getCalls().filter(({ args }) => args[1] === triggerPath);
    expect(triggerWrites.map(({ args }) => args[2])).toEqual([2]);
    expect(active.value).toBe(1);
  });

  it('rechecks an omitted cloud trigger before cancelling Fireplace', async () => {
    const sensorValues = defaultSensorValues();
    const trigger = sensorValues.find(({ type, instance }) => type === OBJ.MULTI_STATE_VALUE && instance === 360)!;
    sensorValues.find(({ type, instance }) => type === OBJ.BINARY_VALUE && instance === 400)!.value = 1;
    trigger.value = 2;
    const triggerPath = bacnetObjectToCloudPath(19, 360);
    let triggerReads = 0;
    mockClient = makeMockCloudClient({ sensorValues });
    mockClient.readDatapoints.callsFake(async (plantId: string, paths: string[]) => {
      const response = buildCloudSensorResponse(plantId, sensorValues);
      if (paths.length === 4 && paths.includes(triggerPath) && ++triggerReads === 2) {
        delete response[`${plantId}${triggerPath}`];
        trigger.value = 1;
      }
      return response;
    });
    registry.registerCloud(UNIT_ID, mock.device, { plantId: PLANT_ID, client: mockClient });

    await registry.setFanMode(UNIT_ID, 'home');

    expect(triggerReads).toBe(3);
    const triggerWrites = mockClient.writeDatapoint.getCalls().filter(({ args }) => args[1] === triggerPath);
    expect(triggerWrites.map(({ args }) => args[2])).toEqual([2]);
  });

  it.each(['home', 'fireplace'])('only resets a pending trigger when its read-back is missing for %s', async (mode) => {
    const sensorValues = defaultSensorValues();
    sensorValues.find(({ type, instance }) => type === OBJ.MULTI_STATE_VALUE && instance === 360)!.value = 2;
    const triggerPath = bacnetObjectToCloudPath(19, 360);
    let triggerReads = 0;
    mockClient = makeMockCloudClient({ sensorValues });
    mockClient.readDatapoints.callsFake(async (plantId: string, paths: string[]) => {
      const response = buildCloudSensorResponse(plantId, sensorValues);
      if (paths.length === 4 && paths.includes(triggerPath) && ++triggerReads > 1) {
        delete response[`${plantId}${triggerPath}`];
      }
      return response;
    });
    registry.registerCloud(UNIT_ID, mock.device, { plantId: PLANT_ID, client: mockClient });

    const result = registry.setFanMode(UNIT_ID, mode);
    if (mode === 'fireplace') {
      await expect(result).rejects.toThrow('Could not clear the fireplace trigger');
    } else {
      await result;
      expect(mockClient.writeDatapoint.calledWith(PLANT_ID, bacnetObjectToCloudPath(19, 42), 3)).toBe(true);
    }
    const triggerWrites = mockClient.writeDatapoint.getCalls().filter(({ args }) => args[1] === triggerPath);
    expect(triggerWrites.map(({ args }) => args[2])).toEqual([1]);
  }, 10000);

  it('clears a stuck cloud trigger before writing the Fireplace runtime and starting it', async () => {
    const sensorValues = defaultSensorValues();
    sensorValues.find(({ type, instance }) => type === OBJ.MULTI_STATE_VALUE && instance === 360)!.value = 2;
    mockClient = makeMockCloudClient({ sensorValues });
    registry.registerCloud(UNIT_ID, mock.device, { plantId: PLANT_ID, client: mockClient });

    await registry.setFanMode(UNIT_ID, 'fireplace');

    const triggerPath = bacnetObjectToCloudPath(19, 360);
    const runtimePath = bacnetObjectToCloudPath(48, 270);
    const writes = mockClient.writeDatapoint.getCalls()
      .filter(({ args }) => args[1] === triggerPath || args[1] === runtimePath);
    expect(writes.map(({ args }) => args.slice(1))).toEqual([
      [triggerPath, 1],
      [runtimePath, 10],
      [triggerPath, 2],
    ]);
  });

  it('requires read-back of a cleared cloud trigger before starting Fireplace', async () => {
    const sensorValues = defaultSensorValues();
    const trigger = sensorValues.find(({ type, instance }) => type === OBJ.MULTI_STATE_VALUE && instance === 360)!;
    const triggerPath = bacnetObjectToCloudPath(19, 360);
    trigger.value = 2;
    mockClient = makeMockCloudClient({ sensorValues });
    mockClient.writeDatapoint.withArgs(PLANT_ID, triggerPath, 1).resolves(true);
    registry.registerCloud(UNIT_ID, mock.device, { plantId: PLANT_ID, client: mockClient });

    await expect(registry.setFanMode(UNIT_ID, 'fireplace')).rejects.toThrow('Could not clear the fireplace trigger');

    expect(mockClient.writeDatapoint.getCalls().map(({ args }) => args.slice(1))).toEqual([[triggerPath, 1]]);
  }, 10000);

  it('cancels temporary high before writing home mode after a transient cloud read failure', async () => {
    const sensorValues = defaultSensorValues().map((entry) => ({ ...entry }));
    const ventilationMode = sensorValues.find((entry) => entry.type === OBJ.MULTI_STATE_VALUE && entry.instance === 42);
    const operationMode = sensorValues.find((entry) => entry.type === OBJ.MULTI_STATE_VALUE && entry.instance === 361);
    const rapidState = sensorValues.find((entry) => entry.type === OBJ.BINARY_VALUE && entry.instance === 15);
    const remainingTempVent = sensorValues.find((entry) => entry.type === OBJ.ANALOG_VALUE && entry.instance === 2005);
    if (!ventilationMode || !operationMode || !rapidState || !remainingTempVent) {
      throw new Error('Expected default sensor values for rapid ventilation cancel test');
    }

    ventilationMode.value = 4;
    operationMode.value = 7;
    rapidState.value = 1;
    remainingTempVent.value = 12;

    mockClient = makeMockCloudClient({ sensorValues });
    registry.registerCloud(UNIT_ID, mock.device, {
      plantId: PLANT_ID,
      client: mockClient,
    });
    await sleep(50);

    const triggerPath = bacnetObjectToCloudPath(19, 360);
    mockClient.readDatapoints.withArgs(PLANT_ID, sinon.match(
      (paths: string[]) => paths.length === 4 && paths.includes(triggerPath),
    )).onFirstCall().rejects(new Error('Temporary network error'));
    await registry.setFanMode(UNIT_ID, 'home');

    const calls = mockClient.writeDatapoint.getCalls();
    const ventCall = calls.find(
      (c: any) => c.args[1] === bacnetObjectToCloudPath(19, 42) && c.args[2] === 3,
    );
    const rapidTriggerCall = calls.find(
      (c: any) => c.args[1] === bacnetObjectToCloudPath(19, 357) && c.args[2] === 2,
    );
    const fireplaceTriggerCall = calls.find(
      (c: any) => c.args[1] === bacnetObjectToCloudPath(19, 360) && c.args[2] === 2,
    );
    const resetTempVentCall = calls.find(
      (c: any) => c.args[1] === bacnetObjectToCloudPath(5, 452),
    );

    expect(ventCall).not.toBe(undefined);
    expect(rapidTriggerCall).not.toBe(undefined);
    expect(fireplaceTriggerCall).toBe(undefined);
    expect(resetTempVentCall).toBe(undefined);
  });

  it('does not start Fireplace when a previously active temporary High cannot be checked', async () => {
    const sensorValues = defaultSensorValues();
    sensorValues.find(({ type, instance }) => type === OBJ.BINARY_VALUE && instance === 15)!.value = 1;
    mockClient = makeMockCloudClient({ sensorValues });
    registry.registerCloud(UNIT_ID, mock.device, { plantId: PLANT_ID, client: mockClient });
    await sleep(50);

    const response = buildCloudSensorResponse(PLANT_ID, sensorValues);
    delete response[`${PLANT_ID}${bacnetObjectToCloudPath(5, 15)}`];
    delete response[`${PLANT_ID}${bacnetObjectToCloudPath(19, 361)}`];
    mockClient.readDatapoints.resolves(response);
    await expect(registry.setFanMode(UNIT_ID, 'fireplace')).rejects.toThrow('Could not confirm temporary High state');

    expect(mockClient.writeDatapoint.called).toBe(false);
  });

  it('writes fan mode fireplace via cloud', async () => {
    registry.registerCloud(UNIT_ID, mock.device, {
      plantId: PLANT_ID,
      client: mockClient,
    });
    await sleep(50);

    await registry.setFanMode(UNIT_ID, 'fireplace');

    // fireplace writes the observed rapid/fireplace trigger sequence.
    const calls = mockClient.writeDatapoint.getCalls();
    const runtimeCall = calls.find(
      (c: any) => c.args[1] === bacnetObjectToCloudPath(48, 270) && c.args[2] === 10,
    );
    const rapidTriggerCall = calls.find(
      (c: any) => c.args[1] === bacnetObjectToCloudPath(19, 357) && c.args[2] === 2,
    );
    const fireplaceTriggerCall = calls.find(
      (c: any) => c.args[1] === bacnetObjectToCloudPath(19, 360) && c.args[2] === 2,
    );
    const resetTempVentCall = calls.find(
      (c: any) => c.args[1] === bacnetObjectToCloudPath(5, 452),
    );
    expect(runtimeCall).not.toBe(undefined);
    expect(rapidTriggerCall).toBe(undefined);
    expect(fireplaceTriggerCall).not.toBe(undefined);
    expect(resetTempVentCall).toBe(undefined);
  });

  it('writes high duration to PIV:293 via cloud', async () => {
    registry.registerCloud(UNIT_ID, mock.device, {
      plantId: PLANT_ID,
      client: mockClient,
    });
    await sleep(50);

    await registry.setRapidVentilationDuration(UNIT_ID, 60);

    const calls = mockClient.writeDatapoint.getCalls();
    const runtimeCall = calls.find(
      (c: any) => c.args[1] === bacnetObjectToCloudPath(48, 293) && c.args[2] === 60,
    );
    expect(runtimeCall).not.toBe(undefined);
  });

  it('writes rapid then fireplace when switching temporary high to fireplace via cloud', async () => {
    const sensorValues = defaultSensorValues().map((entry) => ({ ...entry }));
    const operationMode = sensorValues.find((entry) => entry.type === OBJ.MULTI_STATE_VALUE && entry.instance === 361);
    const rapidState = sensorValues.find((entry) => entry.type === OBJ.BINARY_VALUE && entry.instance === 15);
    if (!operationMode || !rapidState) {
      throw new Error('Expected default sensor values for temporary high fireplace test');
    }

    operationMode.value = 7;
    rapidState.value = 1;

    mockClient = makeMockCloudClient({ sensorValues });
    registry.registerCloud(UNIT_ID, mock.device, {
      plantId: PLANT_ID,
      client: mockClient,
    });
    await sleep(50);

    await registry.setFanMode(UNIT_ID, 'fireplace');

    const calls = mockClient.writeDatapoint.getCalls();
    const rapidTriggerCall = calls.find(
      (c: any) => c.args[1] === bacnetObjectToCloudPath(19, 357) && c.args[2] === 2,
    );
    const fireplaceTriggerCall = calls.find(
      (c: any) => c.args[1] === bacnetObjectToCloudPath(19, 360) && c.args[2] === 2,
    );

    expect(rapidTriggerCall).not.toBe(undefined);
    expect(fireplaceTriggerCall).not.toBe(undefined);
  });

  it('resets filter timer via cloud', async () => {
    registry.registerCloud(UNIT_ID, mock.device, {
      plantId: PLANT_ID,
      client: mockClient,
    });
    await sleep(50);

    await registry.resetFilterTimer(UNIT_ID);

    const [, path, value] = mockClient.writeDatapoint.firstCall.args;
    // filter reset writes 0 to AV:285
    expect(path).toBe(bacnetObjectToCloudPath(2, 285));
    expect(value).toBe(0);
  });

  it('sets Home below the captured limits and Away values via cloud', async () => {
    registry.registerCloud(UNIT_ID, mock.device, {
      plantId: PLANT_ID,
      client: mockClient,
    });
    await sleep(50);

    await registry.setFanProfileMode(UNIT_ID, 'home', 40, 35);

    // Should have written supply and exhaust
    expect(mockClient.writeDatapoint.callCount).to.be.greaterThanOrEqual(2);
    const supplyCall = mockClient.writeDatapoint.getCall(0);
    const exhaustCall = mockClient.writeDatapoint.getCall(1);
    // home supply = AV:1836, home exhaust = AV:1841
    expect(supplyCall.args[1]).toBe(bacnetObjectToCloudPath(2, 1836));
    expect(supplyCall.args[2]).toBe(40);
    expect(exhaustCall.args[1]).toBe(bacnetObjectToCloudPath(2, 1841));
    expect(exhaustCall.args[2]).toBe(35);
  });

  it('lowers Away before Home when both cloud fan profiles change together', async () => {
    registry.registerCloud(UNIT_ID, mock.device, { plantId: PLANT_ID, client: mockClient });
    await sleep(50);

    await registry.setFanProfileModes(UNIT_ID, [
      { mode: 'home', supply: 40, exhaust: 44 },
      { mode: 'away', supply: 30, exhaust: 35 },
    ]);

    const writes = mockClient.writeDatapoint.getCalls().map((call) => [
      cloudPathToBacnetObject(call.args[1]).instance, call.args[2],
    ]);
    expect(writes).toEqual([[1837, 30], [1842, 35], [1836, 40], [1841, 44]]);
    expect(mock.getSetting('fan_profile_away_supply')).toBe(30);
    expect(mock.getSetting('fan_profile_away_exhaust')).toBe(35);
    expect(mock.getSetting('fan_profile_home_supply')).toBe(40);
    expect(mock.getSetting('fan_profile_home_exhaust')).toBe(44);
  });

  it('raises Home before Away when both cloud fan profiles change together', async () => {
    registry.registerCloud(UNIT_ID, mock.device, { plantId: PLANT_ID, client: mockClient });
    await sleep(50);

    await registry.setFanProfileModes(UNIT_ID, [
      { mode: 'away', supply: 85, exhaust: 90 },
      { mode: 'home', supply: 90, exhaust: 95 },
    ]);

    const writes = mockClient.writeDatapoint.getCalls().map((call) => [
      cloudPathToBacnetObject(call.args[1]).instance, call.args[2],
    ]);
    expect(writes).toEqual([[1836, 90], [1841, 95], [1837, 85], [1842, 90]]);
    expect(mock.getSetting('fan_profile_home_supply')).toBe(90);
    expect(mock.getSetting('fan_profile_home_exhaust')).toBe(95);
    expect(mock.getSetting('fan_profile_away_supply')).toBe(85);
    expect(mock.getSetting('fan_profile_away_exhaust')).toBe(90);
  });

  it('reports the cloud rejection and stops after the first forbidden fan profile write', async () => {
    mockClient.writeDatapoint.rejects(new HttpError(403, 'Forbidden'));
    registry.registerCloud(UNIT_ID, mock.device, { plantId: PLANT_ID, client: mockClient });
    await sleep(50);

    await expect(registry.setFanProfileMode(UNIT_ID, 'home', 44, 40)).rejects.toThrow(
      'Flexit cloud rejected the Home fan settings (HTTP 403: Forbidden).',
    );
    expect(mockClient.writeDatapoint.callCount).toBe(1);
    expect(mock.getSetting('fan_profile_home_supply')).toBe(80);
    expect(mock.getSetting('fan_profile_home_exhaust')).toBe(79);
  });

  it('distinguishes a failed confirmation read from a rejected cloud fan profile write', async () => {
    mockClient.writeDatapoint.resolves(true);
    const values = buildCloudSensorResponse(PLANT_ID, defaultSensorValues());
    mockClient.readDatapoints.callsFake(async () => {
      if (mockClient.writeDatapoint.callCount >= 2) throw new HttpError(403, 'Forbidden');
      return values;
    });
    registry.registerCloud(UNIT_ID, mock.device, { plantId: PLANT_ID, client: mockClient });
    await sleep(50);
    const unit = (registry as any).units.get(UNIT_ID);
    // Matching pre-write cache must not substitute for a fresh confirmation.
    unit.probeValues.set('2:1836', 44);
    unit.probeValues.set('2:1841', 40);

    await expect(registry.setFanProfileMode(UNIT_ID, 'home', 44, 40)).rejects.toThrow(
      'The Home fan settings were sent, but could not be confirmed (HTTP 403: Forbidden).',
    );
    expect(mockClient.writeDatapoint.callCount).toBe(2);
    expect(mock.getSetting('fan_profile_home_supply')).toBe(80);
    expect(mock.getSetting('fan_profile_home_exhaust')).toBe(79);
  });

  it('does not report success when cloud acknowledges a fan profile without applying it', async () => {
    mockClient.writeDatapoint.resolves(true);
    registry.registerCloud(UNIT_ID, mock.device, { plantId: PLANT_ID, client: mockClient });
    await sleep(50);

    await expect(registry.setFanProfileMode(UNIT_ID, 'home', 44, 40)).rejects.toThrow(
      'Current: supply 80%; exhaust 79%.',
    );
    expect(mock.getSetting('fan_profile_home_supply')).toBe(80);
    expect(mock.getSetting('fan_profile_home_exhaust')).toBe(79);
  });

  it('syncs lower Home setpoints observed through cloud polling', async () => {
    const sensorValues = defaultSensorValues();
    sensorValues.find((entry) => entry.type === OBJ.ANALOG_VALUE && entry.instance === 1836)!.value = 40;
    sensorValues.find((entry) => entry.type === OBJ.ANALOG_VALUE && entry.instance === 1841)!.value = 35;
    mockClient = makeMockCloudClient({ sensorValues });
    registry.registerCloud(UNIT_ID, mock.device, { plantId: PLANT_ID, client: mockClient });
    await sleep(50);

    expect(mock.getSetting('fan_profile_home_supply')).toBe(40);
    expect(mock.getSetting('fan_profile_home_exhaust')).toBe(35);
    expect(mock.capabilityValues.measure_fan_setpoint_percent).toBe(40);
  });

  it('sets heating coil via cloud', async () => {
    registry.registerCloud(UNIT_ID, mock.device, {
      plantId: PLANT_ID,
      client: mockClient,
    });
    await sleep(50);

    await registry.setHeatingCoilEnabled(UNIT_ID, false);

    const [, path, value] = mockClient.writeDatapoint.firstCall.args;
    // heating coil = BV:445
    expect(path).toBe(bacnetObjectToCloudPath(5, 445));
    expect(value).toBe(0);
  });

  it('marks device unavailable after consecutive cloud poll failures', async () => {
    const failingClient = makeMockCloudClient({});
    failingClient.readDatapoints.rejects(new Error('Network error'));

    registry.registerCloud(UNIT_ID, mock.device, {
      plantId: PLANT_ID,
      client: failingClient,
    });

    // First poll (from registerCloud) fails
    await sleep(50);
    expect(mock.device.setUnavailable.called).toBe(false);

    // Trigger additional poll failures to reach the cloud unavailability threshold (3)
    (registry as any).pollUnit(UNIT_ID);
    await sleep(50);
    (registry as any).pollUnit(UNIT_ID);
    await sleep(50);

    expect(mock.device.setUnavailable.called).toBe(true);
    expect(mock.device.setUnavailable.firstCall.args[0]).to.include('Cloud connection lost');
  });

  it('handles cloud write failure gracefully', async () => {
    const failingClient = makeMockCloudClient({ writeSuccess: false });

    registry.registerCloud(UNIT_ID, mock.device, {
      plantId: PLANT_ID,
      client: failingClient,
    });
    await sleep(50);

    try {
      await registry.writeSetpoint(UNIT_ID, 22);
      expect.fail('Should have thrown');
    } catch (err: any) {
      expect(err.message).to.include('Failed to write');
    }
  });

  it('detects change in dehumidification state', async () => {
    const dehumidificationHandler = sinon.stub();
    registry.setDehumidificationStateChangedHandler(dehumidificationHandler);

    registry.registerCloud(UNIT_ID, mock.device, {
      plantId: PLANT_ID,
      client: mockClient,
    });
    await sleep(100);

    // First poll initializes state (dehumidification = false)
    // Now change to active
    const activeValues = defaultSensorValues().map((v) => {
      if (v.type === OBJ.ANALOG_VALUE && v.instance === 1870) {
        return { ...v, value: 50 }; // positive fan control demand
      }
      return v;
    });
    mockClient.readDatapoints.callsFake(
      async (plantId: string) => buildCloudSensorResponse(plantId, activeValues),
    );

    // Trigger another poll by calling the internal cloud poll via a write
    // We need to wait for the next poll cycle or trigger manually
    // For testing, let's call writeSetpoint which triggers a poll after write
    await registry.writeSetpoint(UNIT_ID, 21);
    await sleep(100);

    // The dehumidification state change handler must have been called
    expect(dehumidificationHandler.called).toBe(true);
    expect(dehumidificationHandler.firstCall.args[0].active).toBe(true);
  });

  it('detects change in free cooling state from actual ventilation mode', async () => {
    const freeCoolingHandler = sinon.stub();
    registry.setFreeCoolingStateChangedHandler(freeCoolingHandler);

    registry.registerCloud(UNIT_ID, mock.device, {
      plantId: PLANT_ID,
      client: mockClient,
    });
    await sleep(100);

    const activeValues = defaultSensorValues().map((v) => {
      if (v.type === OBJ.MULTI_STATE_VALUE && v.instance === 19) {
        return { ...v, value: 10 };
      }
      return v;
    });
    mockClient.readDatapoints.callsFake(
      async (plantId: string) => buildCloudSensorResponse(plantId, activeValues),
    );

    await registry.writeSetpoint(UNIT_ID, 21);
    await sleep(100);

    expect(freeCoolingHandler.called).toBe(true);
    expect(freeCoolingHandler.firstCall.args[0].active).toBe(true);
    expect(mock.capabilityValues['free_cooling_active']).toBe(true);
  });

  it('writes and verifies free cooling settings via cloud', async () => {
    registry.registerCloud(UNIT_ID, mock.device, {
      plantId: PLANT_ID,
      client: mockClient,
    });
    await sleep(50);

    await registry.setFreeCoolingEnabled(UNIT_ID, true);
    await registry.setFreeCoolingTemperatureSetpoint(UNIT_ID, 24.5);
    await registry.setFreeCoolingOutsideTemperatureLimit(UNIT_ID, 16.5);
    await registry.setFreeCoolingMinOnTimeSeconds(UNIT_ID, 1200);

    expect(mockClient.writeDatapoint.calledWith(
      PLANT_ID,
      bacnetObjectToCloudPath(5, 478),
      1,
    )).toBe(true);
    expect(mockClient.writeDatapoint.calledWith(
      PLANT_ID,
      bacnetObjectToCloudPath(2, 2071),
      24.5,
    )).toBe(true);
    expect(mockClient.writeDatapoint.calledWith(
      PLANT_ID,
      bacnetObjectToCloudPath(2, 1934),
      16.5,
    )).toBe(true);
    expect(mockClient.writeDatapoint.calledWith(
      PLANT_ID,
      bacnetObjectToCloudPath(48, 296),
      1200,
    )).toBe(true);

    const settingsCalls = mock.setSettings.getCalls().map((call: any) => call.args[0]);
    expect(settingsCalls.some((value: any) => value?.free_cooling_enabled === true)).toBe(true);
    expect(settingsCalls.some((value: any) => value?.free_cooling_extract_temp_setpoint === 24.5)).toBe(true);
    expect(settingsCalls.some((value: any) => value?.free_cooling_outside_temp_limit === 16.5)).toBe(true);
    expect(settingsCalls.some((value: any) => value?.free_cooling_min_on_time_seconds === 1200)).toBe(true);
  });

  it('writes and verifies free cooling dT and de-icing settings via cloud', async () => {
    registry.registerCloud(UNIT_ID, mock.device, {
      plantId: PLANT_ID,
      client: mockClient,
    });
    await sleep(50);

    await registry.setFreeCoolingDtStart(UNIT_ID, 3);
    await registry.setFreeCoolingDtStop(UNIT_ID, 1);
    await registry.setDeicingEnabled(UNIT_ID, false);
    await registry.setDeicingRotorSpeedPercent(UNIT_ID, 80);
    await registry.setDeicingSupplyFanPercent(UNIT_ID, 20);
    await registry.setDeicingExhaustFanPercent(UNIT_ID, 60);

    const expectedWrites: Array<[number, number, number]> = [
      [OBJ.ANALOG_VALUE, 1936, 3],
      [OBJ.ANALOG_VALUE, 1937, 1],
      [OBJ.BINARY_VALUE, 406, 0],
      [OBJ.ANALOG_VALUE, 1852, 80],
      [OBJ.ANALOG_VALUE, 1878, 20],
      [OBJ.ANALOG_VALUE, 1958, 60],
    ];
    for (const [type, instance, value] of expectedWrites) {
      expect(
        mockClient.writeDatapoint.calledWith(PLANT_ID, bacnetObjectToCloudPath(type, instance), value),
        `${type}:${instance} written as ${value}`,
      ).toBe(true);
    }

    const settingsCalls = mock.setSettings.getCalls().map((call: any) => call.args[0]);
    expect(settingsCalls.some((value: any) => value?.free_cooling_dt_start_k === 3)).toBe(true);
    expect(settingsCalls.some((value: any) => value?.free_cooling_dt_stop_k === 1)).toBe(true);
    expect(settingsCalls.some((value: any) => value?.deicing_enabled === false)).toBe(true);
    expect(settingsCalls.some((value: any) => value?.deicing_rotor_speed_percent === 80)).toBe(true);
    expect(settingsCalls.some((value: any) => value?.deicing_supply_fan_percent === 20)).toBe(true);
    expect(settingsCalls.some((value: any) => value?.deicing_exhaust_fan_percent === 60)).toBe(true);
  });

  it('publishes de-icing state and read-only unit values from cloud data', async () => {
    const client = makeMockCloudClient({
      sensorValues: [
        ...defaultSensorValues(),
        { type: OBJ.BINARY_VALUE, instance: 404, value: 0 }, // de-icing rotor request
        { type: OBJ.BINARY_VALUE, instance: 405, value: 1 }, // de-icing fan request
        { type: OBJ.POSITIVE_INTEGER_VALUE, instance: 272, value: 420 }, // de-icing activation time
        { type: OBJ.ANALOG_VALUE, instance: 1943, value: -9 }, // off-time ramp end
      ],
    });
    registry.registerCloud(UNIT_ID, mock.device, { plantId: PLANT_ID, client });
    await sleep(100);

    expect(mock.capabilityValues['deicing_active']).toBe(true);
    const settingsCalls = mock.setSettings.getCalls().map((call: any) => call.args[0]);
    expect(settingsCalls.some((value: any) => value?.deicing_active_time === '420 s')).toBe(true);
    expect(settingsCalls.some((value: any) => value?.deicing_off_time_ramp_end_temperature === '-9 °C')).toBe(true);
  });

  it('computes filter life correctly from cloud data', async () => {
    registry.registerCloud(UNIT_ID, mock.device, {
      plantId: PLANT_ID,
      client: mockClient,
    });
    await sleep(100);

    // filter_time = 1000, filter_limit = 4392
    // life = (1 - 1000/4392) * 100 ≈ 77.2%
    const filterLife = mock.capabilityValues['measure_hepa_filter'];
    expect(filterLife).to.be.a('number');
    expect(filterLife).toBeCloseTo(77.2, 0.5);
  });

  it('syncs fan profile settings from cloud poll', async () => {
    registry.registerCloud(UNIT_ID, mock.device, {
      plantId: PLANT_ID,
      client: mockClient,
    });
    await sleep(100);

    // After first poll, settings should be synced from the cloud data
    // The mock device starts with default settings that match, so no sync needed
    // Let's change the cloud values and poll again
    const updatedValues = defaultSensorValues().map((v) => {
      if (v.type === OBJ.ANALOG_VALUE && v.instance === 1836) {
        return { ...v, value: 70 }; // home supply changed
      }
      return v;
    });
    mockClient.readDatapoints.callsFake(
      async (plantId: string) => buildCloudSensorResponse(plantId, updatedValues),
    );

    // Trigger another poll via a write
    await registry.writeSetpoint(UNIT_ID, 21);
    await sleep(100);

    // Check that setSettings was called with the new fan profile value
    const settingsCalls = mock.setSettings.getCalls();
    const hasUpdatedFanSetting = settingsCalls.some(
      (call: any) => call.args[0]?.fan_profile_home_supply === 70,
    );
    expect(hasUpdatedFanSetting).toBe(true);
  });

  it('does not enter cooker mode via cloud (cooker is not cloud-controllable)', async () => {
    // The ClimatixIC API forbids relinquishing BV:402, so cooker would strand the unit.
    // The cloud driver only tracks cooker; selecting it is a no-op (no datapoint write).
    registry.registerCloud(UNIT_ID, mock.device, {
      plantId: PLANT_ID,
      client: mockClient,
    });
    await sleep(50);

    await registry.setFanMode(UNIT_ID, 'cooker');

    expect(mockClient.writeDatapoint.called).toBe(false);
  });

  it('does not relinquish cooker (BV:402) when leaving cooker mode via cloud', async () => {
    // Leaving cooker must not fire the forbidden BV:402 relinquish/write — that 403s and
    // strands the unit. The cloud may still set the requested base mode (comfort/vent).
    const sensorValues = defaultSensorValues().map((entry) => ({ ...entry }));
    const operationMode = sensorValues.find((entry) => entry.type === OBJ.MULTI_STATE_VALUE && entry.instance === 361);
    if (!operationMode) {
      throw new Error('Expected default sensor values for cooker exit test');
    }
    operationMode.value = 5; // unit currently reports cooker hood active

    mockClient = makeMockCloudClient({ sensorValues });
    registry.registerCloud(UNIT_ID, mock.device, {
      plantId: PLANT_ID,
      client: mockClient,
    });
    await sleep(50);

    await registry.setFanMode(UNIT_ID, 'home');

    const cookerWrite = mockClient.writeDatapoint.getCalls().find(
      (c: any) => c.args[1] === bacnetObjectToCloudPath(5, 402),
    );
    expect(cookerWrite).toBe(undefined);
  });

  it('uses cloud-specific unavailable message on poll failure, not BACnet rediscovery', async () => {
    const failingClient = makeMockCloudClient({});
    failingClient.readDatapoints.rejects(new Error('Network error'));

    registry.registerCloud(UNIT_ID, mock.device, {
      plantId: PLANT_ID,
      client: failingClient,
    });

    // Trigger enough failures to mark unavailable
    await sleep(50);
    (registry as any).pollUnit(UNIT_ID);
    await sleep(50);
    (registry as any).pollUnit(UNIT_ID);
    await sleep(50);

    expect(mock.device.setUnavailable.called).toBe(true);
    const message = mock.device.setUnavailable.firstCall.args[0];
    // Should be a cloud-specific message, not BACnet "will auto-reconnect when found"
    expect(message).to.include('Cloud');
    expect(message).to.not.include('auto-reconnect');
  });

  it('does not run concurrent cloud polls', async () => {
    let pollResolve: (() => void) | undefined;
    const slowClient = makeMockCloudClient({});
    slowClient.readDatapoints.callsFake(
      () => new Promise((resolve) => {
        pollResolve = () => resolve(buildCloudSensorResponse(PLANT_ID, defaultSensorValues()));
      }),
    );

    registry.registerCloud(UNIT_ID, mock.device, {
      plantId: PLANT_ID,
      client: slowClient,
    });
    await sleep(10);

    // First poll is still in flight
    expect(slowClient.readDatapoints.callCount).toBe(1);

    // Trigger another poll while first is in progress
    (registry as any).pollUnit(UNIT_ID);
    await sleep(10);

    // Second poll should have been skipped
    expect(slowClient.readDatapoints.callCount).toBe(1);

    // Resolve the first poll
    pollResolve!();
    await sleep(50);
  });

  it('destroys duplicate client when registering second device to existing cloud unit', () => {
    registry.registerCloud(UNIT_ID, mock.device, {
      plantId: PLANT_ID,
      client: mockClient,
    });

    const otherClient = makeMockCloudClient({});
    const otherMock = makeMockDevice();
    registry.registerCloud(UNIT_ID, otherMock.device, {
      plantId: PLANT_ID,
      client: otherClient,
    });
    // The duplicate client should be destroyed to avoid leaks
    expect(otherClient.destroy.called).toBe(true);
  });

  it('throws when registering cloud unit with mismatched plantId', () => {
    registry.registerCloud(UNIT_ID, mock.device, {
      plantId: PLANT_ID,
      client: mockClient,
    });

    const otherClient = makeMockCloudClient({});
    const otherMock = makeMockDevice();
    try {
      registry.registerCloud(UNIT_ID, otherMock.device, {
        plantId: 'DIFFERENT_PLANT',
        client: otherClient,
      });
      expect.fail('Should have thrown');
    } catch (err: any) {
      expect(err.message).to.include('plantId');
    }
  });

  it('sets unit unavailable on auth failure during cloud poll', async () => {
    const authFailClient = makeMockCloudClient({});
    authFailClient.readDatapoints.rejects(new AuthenticationError('Token expired'));

    registry.registerCloud(UNIT_ID, mock.device, {
      plantId: PLANT_ID,
      client: authFailClient,
    });
    await sleep(50);

    expect(mock.device.setUnavailable.called).toBe(true);
    expect(mock.device.setUnavailable.firstCall.args[0]).to.include('repair');
  });

  it('unregisters cloud device cleanly', async () => {
    registry.registerCloud(UNIT_ID, mock.device, {
      plantId: PLANT_ID,
      client: mockClient,
    });
    await sleep(50);

    registry.unregister(UNIT_ID, mock.device);
    expect(mockClient.destroy.called).toBe(true);
  });

  it('stops poll interval on auth failure during cloud poll', async () => {
    const authFailClient = makeMockCloudClient({});
    authFailClient.readDatapoints.rejects(new AuthenticationError('Token expired'));

    registry.registerCloud(UNIT_ID, mock.device, {
      plantId: PLANT_ID,
      client: authFailClient,
    });
    await sleep(50);

    // Auth failure should have cleared the poll interval
    const unit = (registry as any).units.get(UNIT_ID);
    expect(unit.pollInterval).toBe(null);
  });

  it('hasCloudUnit returns false for unknown unit and true for registered unit', () => {
    expect(registry.hasCloudUnit(UNIT_ID)).toBe(false);

    registry.registerCloud(UNIT_ID, mock.device, {
      plantId: PLANT_ID,
      client: mockClient,
    });

    expect(registry.hasCloudUnit(UNIT_ID)).toBe(true);
  });

  it('restoreCloudAuth restores polling after auth failure', async () => {
    const client = makeMockCloudClient({});
    client.readDatapoints.rejects(new AuthenticationError('Token expired'));

    registry.registerCloud(UNIT_ID, mock.device, {
      plantId: PLANT_ID,
      client,
    });
    await sleep(50);

    // Device should be unavailable with polling stopped
    expect(mock.device.setUnavailable.called).toBe(true);
    const unit = (registry as any).units.get(UNIT_ID);
    expect(unit.pollInterval).toBe(null);

    // Now restore auth with a fresh token and make reads succeed again
    client.readDatapoints.resolves({});
    const newToken = {
      accessToken: 'new-access',
      refreshToken: 'new-refresh',
      expiresAt: Date.now() + 86400000,
    };
    registry.restoreCloudAuth(UNIT_ID, newToken);
    await sleep(50);

    expect(client.restoreToken.calledWith(newToken)).toBe(true);
    expect(mock.device.setAvailable.called).toBe(true);
    expect(unit.pollInterval).not.toBe(null);
  });

  it('restoreCloudAuth preserves existing refresh token when new token has null', async () => {
    registry.registerCloud(UNIT_ID, mock.device, {
      plantId: PLANT_ID,
      client: mockClient,
    });
    await sleep(50);

    // Simulate the client already having a refresh token
    mockClient.getToken.returns({
      accessToken: 'old-access',
      refreshToken: 'existing-refresh',
      expiresAt: Date.now() + 86400000,
    });

    const tokenWithoutRefresh = {
      accessToken: 'new-access',
      refreshToken: null,
      expiresAt: Date.now() + 86400000,
    };
    registry.restoreCloudAuth(UNIT_ID, tokenWithoutRefresh);

    const restored = mockClient.restoreToken.lastCall.args[0];
    expect(restored.accessToken).toBe('new-access');
    expect(restored.refreshToken).toBe('existing-refresh');
  });

  it('propagates AuthenticationError from cloud write', async () => {
    const authFailClient = makeMockCloudClient({});
    // readDatapoints succeeds for initial poll, but writeDatapoint throws auth error
    authFailClient.writeDatapoint.rejects(new AuthenticationError('Token expired'));

    registry.registerCloud(UNIT_ID, mock.device, {
      plantId: PLANT_ID,
      client: authFailClient,
    });
    await sleep(50);

    try {
      await registry.writeSetpoint(UNIT_ID, 22);
      expect.fail('Should have thrown AuthenticationError');
    } catch (err: any) {
      expect(err.name).toBe('AuthenticationError');
    }
  });
});

describe('Cloud transport – FlexitCloudClient', () => {
  let fetchStub: sinon.SinonStub;
  const originalFetch = globalThis.fetch;

  beforeEach(() => {
    fetchStub = sinon.stub();
    globalThis.fetch = fetchStub as any;
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
  });

  function mockFetchResponse(body: any, status = 200) {
    return {
      ok: status >= 200 && status < 300,
      status,
      statusText: status === 200 ? 'OK' : 'Error',
      json: async () => body,
    };
  }

  it('authenticates with password and receives refresh token', async () => {
    fetchStub.resolves(mockFetchResponse({
      access_token: 'my-token',
      token_type: 'bearer',
      expires_in: 172799,
      refresh_token: 'my-refresh-token',
      userName: 'test@example.com',
      '.issued': 'Mon, 01 Jan 2024 00:00:00 GMT',
      '.expires': 'Wed, 03 Jan 2024 00:00:00 GMT',
    }));

    const client = new FlexitCloudClient();
    const token = await client.authenticateWithPassword('test@example.com', 'secret');

    expect(token.accessToken).toBe('my-token');
    expect(token.refreshToken).toBe('my-refresh-token');
    expect(token.expiresAt).to.be.a('number');
    expect(client.hasValidToken()).toBe(true);

    // Verify the request includes include_refresh_token
    expect(fetchStub.calledOnce).toBe(true);
    const [url, options] = fetchStub.firstCall.args;
    expect(url).to.include('/Token');
    expect(options.method).toBe('POST');
    expect(options.body).to.include('grant_type=password');
    expect(options.body).to.include('include_refresh_token=true');
    expect(options.body).to.include('username=test%40example.com');
  });

  it('authenticates with refresh token', async () => {
    fetchStub.resolves(mockFetchResponse({
      access_token: 'new-access',
      token_type: 'bearer',
      expires_in: 172799,
      refresh_token: 'new-refresh',
    }));

    const client = new FlexitCloudClient();
    const token = await client.authenticateWithRefreshToken('old-refresh');

    expect(token.accessToken).toBe('new-access');
    expect(token.refreshToken).toBe('new-refresh');
    expect(client.hasValidToken()).toBe(true);

    const [, options] = fetchStub.firstCall.args;
    expect(options.body).to.include('grant_type=refresh_token');
    expect(options.body).to.include('refresh_token=old-refresh');
    expect(options.body).to.include('include_refresh_token=true');
  });

  it('throws AuthenticationError when refresh token is invalid (400)', async () => {
    fetchStub.resolves(mockFetchResponse({ error: 'invalid_grant' }, 400));

    const client = new FlexitCloudClient();
    try {
      await client.authenticateWithRefreshToken('bad-token');
      expect.fail('Should have thrown');
    } catch (err: any) {
      expect(err).to.be.an.instanceOf(AuthenticationError);
      expect(err.message).to.include('Refresh token authentication failed');
    }
  });

  it('throws AuthenticationError when refresh returns 401', async () => {
    fetchStub.resolves(mockFetchResponse({ error: 'unauthorized' }, 401));

    const client = new FlexitCloudClient();
    try {
      await client.authenticateWithRefreshToken('bad-token');
      expect.fail('Should have thrown');
    } catch (err: any) {
      expect(err).to.be.an.instanceOf(AuthenticationError);
    }
  });

  it('throws plain Error (not AuthenticationError) for transient refresh failures', async () => {
    fetchStub.resolves(mockFetchResponse({}, 503));

    const client = new FlexitCloudClient();
    try {
      await client.authenticateWithRefreshToken('good-token');
      expect.fail('Should have thrown');
    } catch (err: any) {
      expect(err).to.not.be.an.instanceOf(AuthenticationError);
      expect(err.message).to.include('503');
    }
  });

  it('notifies on token refresh via callback', async () => {
    fetchStub.resolves(mockFetchResponse({
      access_token: 'tok',
      expires_in: 172799,
      refresh_token: 'ref',
    }));

    const client = new FlexitCloudClient();
    const callback = sinon.stub();
    client.onTokenRefreshed(callback);

    await client.authenticateWithPassword('user', 'pass');

    expect(callback.calledOnce).toBe(true);
    expect(callback.firstCall.args[0].accessToken).toBe('tok');
    expect(callback.firstCall.args[0].refreshToken).toBe('ref');
  });

  it('restores token and uses it for API calls', async () => {
    // Only plants call expected (no auth call since token is valid)
    fetchStub.resolves(mockFetchResponse({
      totalCount: 1,
      items: [{
        id: 'PLANT_123',
        name: 'My Unit',
        serialNumber: '800131-123456',
        isOnline: 'True',
      }],
    }));

    const client = new FlexitCloudClient();
    client.restoreToken({
      accessToken: 'restored-token',
      refreshToken: 'stored-refresh',
      expiresAt: Date.now() + 86_400_000,
    });

    const plants = await client.findPlants();

    expect(plants).to.have.lengthOf(1);
    expect(plants[0].id).toBe('PLANT_123');
    // Should not have made an auth call
    expect(fetchStub.calledOnce).toBe(true);
    const [, options] = fetchStub.firstCall.args;
    expect(options.headers.Authorization).toBe('Bearer restored-token');
  });

  it('reads datapoints', async () => {
    fetchStub.resolves(mockFetchResponse({
      totalCount: 1,
      values: {
        'PLANT_123;1!000000004000055': {
          value: { value: 21.5, statusFlags: 0 },
        },
      },
    }));

    const client = new FlexitCloudClient();
    client.restoreToken({
      accessToken: 'token',
      refreshToken: 'ref',
      expiresAt: Date.now() + 86_400_000,
    });
    const values = await client.readDatapoints('PLANT_123', [';1!000000004000055']);

    expect(values['PLANT_123;1!000000004000055']).not.toBe(undefined);
    expect(values['PLANT_123;1!000000004000055'].value.value).toBe(21.5);
  });

  it('writes datapoint', async () => {
    fetchStub.resolves(mockFetchResponse({
      stateTexts: { 'PLANT_123;1!0020007CA000055': 'Success' },
    }));

    const client = new FlexitCloudClient();
    client.restoreToken({
      accessToken: 'token',
      refreshToken: 'ref',
      expiresAt: Date.now() + 86_400_000,
    });
    const success = await client.writeDatapoint('PLANT_123', ';1!0020007CA000055', 22);

    expect(success).toBe(true);

    const [url, options] = fetchStub.firstCall.args;
    expect(url).to.include('/DataPoints/');
    expect(options.method).toBe('PUT');
    const body = JSON.parse(options.body);
    expect(body.Value).toBe('22');
  });

  it('handles write failure', async () => {
    fetchStub.resolves(mockFetchResponse({
      stateTexts: { 'PLANT_123;1!0020007CA000055': 'Error' },
    }));

    const client = new FlexitCloudClient();
    client.restoreToken({
      accessToken: 'token',
      refreshToken: 'ref',
      expiresAt: Date.now() + 86_400_000,
    });
    const success = await client.writeDatapoint('PLANT_123', ';1!0020007CA000055', 22);

    expect(success).toBe(false);
  });

  it('handles HTTP error on password auth', async () => {
    fetchStub.resolves(mockFetchResponse({}, 401));

    const client = new FlexitCloudClient();
    try {
      await client.authenticateWithPassword('user', 'wrong-pass');
      expect.fail('Should have thrown');
    } catch (err: any) {
      expect(err.message).to.include('401');
    }
  });

  it('refreshes token via refresh_token grant when expired', async () => {
    // Refresh token call
    fetchStub.onFirstCall().resolves(mockFetchResponse({
      access_token: 'token-2',
      expires_in: 172799,
      refresh_token: 'new-refresh',
    }));
    // Plants request with new token
    fetchStub.onSecondCall().resolves(mockFetchResponse({
      totalCount: 0,
      items: [],
    }));

    const client = new FlexitCloudClient();
    client.restoreToken({
      accessToken: 'token-1',
      refreshToken: 'old-refresh',
      expiresAt: 0, // already expired
    });

    expect(client.hasValidToken()).toBe(false);

    // Next request should trigger refresh_token grant, not password grant
    await client.findPlants();

    expect(fetchStub.callCount).toBe(2);
    const [, authOptions] = fetchStub.firstCall.args;
    expect(authOptions.body).to.include('grant_type=refresh_token');
    expect(authOptions.body).to.include('refresh_token=old-refresh');
  });

  it('throws AuthenticationError when token expired and no refresh token', async () => {
    const client = new FlexitCloudClient();
    client.restoreToken({
      accessToken: 'expired',
      refreshToken: null,
      expiresAt: 0,
    });

    try {
      await client.findPlants();
      expect.fail('Should have thrown');
    } catch (err: any) {
      expect(err).to.be.an.instanceOf(AuthenticationError);
      expect(err.message).to.include('no refresh token');
    }
  });

  it('throws AuthenticationError when no token at all', async () => {
    const client = new FlexitCloudClient();

    try {
      await client.findPlants();
      expect.fail('Should have thrown');
    } catch (err: any) {
      expect(err).to.be.an.instanceOf(AuthenticationError);
      expect(err.message).to.include('No token');
    }
  });

  it('getToken returns a copy of the current token', async () => {
    fetchStub.resolves(mockFetchResponse({
      access_token: 'tok',
      expires_in: 172799,
      refresh_token: 'ref',
    }));

    const client = new FlexitCloudClient();
    expect(client.getToken()).toBe(null);

    await client.authenticateWithPassword('u', 'p');
    const token = client.getToken();
    expect(token).not.toBe(null);
    expect(token!.accessToken).toBe('tok');
    expect(token!.refreshToken).toBe('ref');
  });

  it('destroy clears token and callback', () => {
    const client = new FlexitCloudClient();
    client.restoreToken({
      accessToken: 'tok',
      refreshToken: 'ref',
      expiresAt: Date.now() + 86_400_000,
    });
    client.destroy();
    expect(client.hasValidToken()).toBe(false);
    expect(client.getToken()).toBe(null);
  });

  it('passes abort signal to fetch', async () => {
    fetchStub.resolves(mockFetchResponse({
      access_token: 'tok',
      token_type: 'bearer',
      expires_in: 172799,
      refresh_token: 'ref',
    }));

    const client = new FlexitCloudClient();
    await client.authenticateWithPassword('user', 'pass');

    // Verify that fetch was called with a signal option
    const callArgs = fetchStub.firstCall.args;
    expect(callArgs[1]).to.have.property('signal');
    expect(callArgs[1].signal).toBeInstanceOf(AbortSignal);
  });
});

describe('Cloud transport – poll and write failure reporting', () => {
  let registry: InstanceType<typeof UnitRegistry>;
  let mock: ReturnType<typeof makeMockDevice>;
  let logger: { log: sinon.SinonStub; error: sinon.SinonStub; warn: sinon.SinonStub };

  beforeEach(() => {
    registry = new UnitRegistry({
      getBacnetClient: () => ({}),
      discoverFlexitUnits: async () => [],
    });
    logger = { log: sinon.stub(), error: sinon.stub(), warn: sinon.stub() };
    registry.setLogger(logger);
    mock = makeMockDevice();
  });

  afterEach(() => {
    registry.destroy();
  });

  /** Union of every path requested across a poll, which may be split into several chunked reads. */
  const requestedPaths = (client: ReturnType<typeof makeMockCloudClient>) => (
    client.readDatapoints.getCalls().flatMap((call) => call.args[1] as string[])
  );

  it('reports the plant and datapoint count when a cloud poll request fails', async () => {
    const failingClient = makeMockCloudClient({});
    failingClient.readDatapoints.rejects(new HttpError(403, 'Forbidden'));

    registry.registerCloud(UNIT_ID, mock.device, { plantId: PLANT_ID, client: failingClient });
    await sleep(50);

    expect(logger.error.calledWithMatch(
      new RegExp(
        `^\\[UnitRegistry\\] Cloud readDatapoints failed for ${UNIT_ID}`
        + ` \\(plant ${PLANT_ID}, \\d+ datapoints\\): HTTP 403: Forbidden$`,
      ),
      sinon.match.instanceOf(HttpError),
    )).toBe(true);
  });

  it('reports the path and value when a cloud write request fails', async () => {
    const failingClient = makeMockCloudClient({});
    failingClient.writeDatapoint.rejects(new HttpError(500, 'Server Error'));

    registry.registerCloud(UNIT_ID, mock.device, { plantId: PLANT_ID, client: failingClient });
    await sleep(50);

    try {
      await registry.writeSetpoint(UNIT_ID, 22);
    } catch {
      // the write is expected to fail; the log is what matters here
    }

    expect(logger.error.calledWithMatch(
      new RegExp(
        `^\\[UnitRegistry\\] Cloud writeDatapoint failed for ${UNIT_ID}`
        + ` \\(plant ${PLANT_ID}, path .+, value .+\\): HTTP 500: Server Error$`,
      ),
      sinon.match.instanceOf(HttpError),
    )).toBe(true);
  });

  it('halts polling and marks the device unavailable when no supported datapoints remain', async () => {
    const client = makeMockCloudClient({});
    registry.registerCloud(UNIT_ID, mock.device, { plantId: PLANT_ID, client });
    await sleep(50);

    const unit = (registry as any).units.get(UNIT_ID);
    unit.unsupportedCloudPollPaths = new Set(requestedPaths(client));

    (registry as any).pollUnit(UNIT_ID);
    await sleep(50);

    expect(unit.pollInterval).toBe(null);
    expect(mock.device.setUnavailable.calledWithMatch('Cloud polling stopped')).toBe(true);
    expect(logger.error.calledWithMatch(
      `[UnitRegistry] Cloud poll stopped for ${UNIT_ID}: no supported datapoints remain`,
    )).toBe(true);
  });

  it('excludes the final supported datapoint on a 404 and stops polling on the next cycle', async () => {
    const unsupportedPath = bacnetObjectToCloudPath(48, 318);
    const client = makeMockCloudClient({ unsupportedReadPaths: [unsupportedPath] });

    registry.registerCloud(UNIT_ID, mock.device, { plantId: PLANT_ID, client });
    await sleep(100);

    // Leave the 404-ing datapoint as the only one still considered supported.
    const unit = (registry as any).units.get(UNIT_ID);
    unit.unsupportedCloudPollPaths = new Set(
      requestedPaths(client).filter((path) => path !== unsupportedPath),
    );

    // A single remaining path that 404s is absorbed: it is excluded, and the poll
    // yields nothing rather than counting a failure.
    (registry as any).pollUnit(UNIT_ID);
    await sleep(50);

    expect(unit.unsupportedCloudPollPaths.has(unsupportedPath)).toBe(true);
    expect(unit.pollInterval).not.toBe(null);

    // With nothing supported left, the following poll is the one that stops polling.
    (registry as any).pollUnit(UNIT_ID);
    await sleep(50);

    expect(unit.pollInterval).toBe(null);
    expect(mock.device.setUnavailable.calledWithMatch('Cloud polling stopped')).toBe(true);
  });

  it('reads the written datapoint back directly when the full poll still reports the old value', async () => {
    const freeCoolingPath = bacnetObjectToCloudPath(5, 478);
    const client = makeMockCloudClient({});
    let freeCoolingEnabled = 0;

    client.writeDatapoint.callsFake(async (_plantId: string, path: string, value: number | string | null) => {
      if (path === freeCoolingPath) freeCoolingEnabled = Number(value);
      return true;
    });
    client.readDatapoints.callsFake(async (plantId: string, paths: string[]) => {
      const response = buildCloudSensorResponse(plantId, defaultSensorValues());
      const targetedRead = paths.length === 1 && paths[0] === freeCoolingPath;
      response[`${plantId}${freeCoolingPath}`] = {
        value: {
          // the full poll is deliberately stale; only the targeted re-read sees the new value
          value: targetedRead ? freeCoolingEnabled : 0,
          statusFlags: 0,
          reliability: 0,
          eventState: 0,
        },
      };
      return response;
    });

    registry.registerCloud(UNIT_ID, mock.device, { plantId: PLANT_ID, client });
    await sleep(50);

    await registry.setFreeCoolingEnabled(UNIT_ID, true);

    expect(client.readDatapoints.getCalls().some(
      (call) => (call.args[1] as string[]).length === 1 && (call.args[1] as string[])[0] === freeCoolingPath,
    )).toBe(true);
    expect(mock.setSettings.calledWithMatch({ free_cooling_enabled: true })).toBe(true);
  });
});
