import { z } from 'zod';

const positiveInt = (fallback: number, max: number) =>
  z.coerce.number().int().min(1).max(max).default(fallback);

const schema = z.object({
  FRIEND_REQUEST_MAX_PER_HOUR: positiveInt(10, 1_000),
  FRIEND_REQUEST_MAX_PER_DAY: positiveInt(40, 10_000),
  FRIEND_REQUEST_MAX_PENDING_SENT: positiveInt(100, 10_000),
  FRIEND_REQUEST_REJECT_COOLDOWN_MINUTES: positiveInt(1_440, 43_200),
  FRIEND_REQUEST_CANCEL_COOLDOWN_MINUTES: positiveInt(10, 43_200),
  TOURNAMENT_INVITATION_MAX_PER_HOUR: positiveInt(20, 1_000),
  TOURNAMENT_INVITATION_MAX_PER_DAY: positiveInt(80, 10_000),
  TOURNAMENT_INVITATION_COOLDOWN_MINUTES: positiveInt(1_440, 43_200),
  SAFETY_REPORT_MAX_PER_HOUR: positiveInt(10, 1_000),
  SAFETY_REPORT_MAX_PER_DAY: positiveInt(30, 10_000),
});

export type SocialLimitsConfig = {
  friendRequests: {
    maxPerHour: number;
    maxPerDay: number;
    maxPendingSent: number;
    rejectCooldownMinutes: number;
    cancelCooldownMinutes: number;
  };
  tournamentInvitations: {
    maxPerHour: number;
    maxPerDay: number;
    cooldownMinutes: number;
  };
  safetyReports: {
    maxPerHour: number;
    maxPerDay: number;
  };
};

export function loadSocialLimitsConfig(
  source: NodeJS.ProcessEnv = process.env,
): SocialLimitsConfig {
  const result = schema.safeParse(source);
  if (!result.success) {
    throw new Error(
      `Configuración antiabuso inválida: ${result.error.issues.map((issue) => issue.path.join('.')).join(', ')}`,
    );
  }
  const v = result.data;
  return {
    friendRequests: {
      maxPerHour: v.FRIEND_REQUEST_MAX_PER_HOUR,
      maxPerDay: v.FRIEND_REQUEST_MAX_PER_DAY,
      maxPendingSent: v.FRIEND_REQUEST_MAX_PENDING_SENT,
      rejectCooldownMinutes: v.FRIEND_REQUEST_REJECT_COOLDOWN_MINUTES,
      cancelCooldownMinutes: v.FRIEND_REQUEST_CANCEL_COOLDOWN_MINUTES,
    },
    tournamentInvitations: {
      maxPerHour: v.TOURNAMENT_INVITATION_MAX_PER_HOUR,
      maxPerDay: v.TOURNAMENT_INVITATION_MAX_PER_DAY,
      cooldownMinutes: v.TOURNAMENT_INVITATION_COOLDOWN_MINUTES,
    },
    safetyReports: {
      maxPerHour: v.SAFETY_REPORT_MAX_PER_HOUR,
      maxPerDay: v.SAFETY_REPORT_MAX_PER_DAY,
    },
  };
}
