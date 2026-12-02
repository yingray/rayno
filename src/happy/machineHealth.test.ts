import { describe, expect, it } from 'vitest';
import { getDiskFreePercent, isDiskLow, parseMachineHealth } from './machineHealth';

const GB = 1024 ** 3;

describe('Machine health disk reading', () => {
  it('should read the total and free space from the df line in kilobytes', () => {
    // Arrange
    const stdout = 'os=Darwin\ndisk=1048576000 262144000\n';
    // Act
    const health = parseMachineHealth(stdout);
    // Assert
    expect(health.disk).toEqual({ totalBytes: 1000 * GB, freeBytes: 250 * GB });
  });

  it('should return null when df printed nothing', () => {
    // Arrange
    const stdout = 'os=Linux\ndisk=\n';
    // Act
    const health = parseMachineHealth(stdout);
    // Assert
    expect(health.disk).toBeNull();
  });

  it('should warn only below ten percent free space', () => {
    // Arrange
    const almost = { totalBytes: 100 * GB, freeBytes: 10 * GB };
    const low = { totalBytes: 994 * GB, freeBytes: 38 * GB };
    // Act
    const results = [isDiskLow(almost), isDiskLow(low), isDiskLow(null), isDiskLow(undefined)];
    // Assert
    expect(results).toEqual([false, true, false, false]);
    expect(getDiskFreePercent(low)).toBe(3);
    expect(getDiskFreePercent({ totalBytes: 0, freeBytes: 0 })).toBeNull();
  });
});
