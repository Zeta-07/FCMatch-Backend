export type MatchStatus =
  | 'blocked'
  | 'pending'
  | 'reported'
  | 'confirmed'
  | 'disputed'
  | 'cancelled'
  | 'wo';
export type MatchRow = {
  id: string;
  tournament_id: string;
  tie_id: string | null;
  regular_round_id: string | null;
  group_id: string | null;
  round_number: number;
  stage_kind: 'regular' | 'knockout';
  leg: number;
  home_id: string;
  away_id: string;
  status: MatchStatus;
  home_score: number | null;
  away_score: number | null;
  confirmed_at: Date | null;
  created_at: Date;
};
export type TieRow = {
  id: string;
  round_id: string;
  position: number;
  number: number;
  home_id: string | null;
  away_id: string | null;
  home_source: string | null;
  away_source: string | null;
  winner_id: string | null;
  status: 'waiting' | 'playing' | 'resolved' | 'bye' | 'wo' | 'empty';
};
export type ReportRow = {
  id: string;
  match_id: string;
  reporter_id: string;
  home_score: number;
  away_score: number;
  version: number;
  auto_confirm_at: Date;
};
export type Score = { homeScore: number; awayScore: number };
export type EvidenceRow = {
  id: string;
  report_id: string;
  object_key: string;
  content_type: string;
  size: number;
  deleted_at: Date | null;
};
export type MatchQuery = {
  page: number;
  limit: number;
  participant?: string | undefined;
  status?: MatchStatus | undefined;
  round?: number | undefined;
  phase?: 'regular' | 'knockout' | undefined;
  group?: string | undefined;
};
