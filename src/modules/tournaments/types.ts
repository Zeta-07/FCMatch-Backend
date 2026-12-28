export type TournamentFormat = 'league' | 'knockout' | 'groups';
export type AdvanceMode = 'free' | 'rounds';
export type TournamentStatus =
  'draft' | 'open' | 'in_progress' | 'finished' | 'cancelled';
export type MemberStatus = 'active' | 'withdrawn' | 'expelled' | 'disqualified';
export type TournamentInput = {
  publication?: 'draft' | 'open' | undefined;
  name?: string | null | undefined;
  description?: string | null | undefined;
  badge?: 'generic' | 'shield' | 'trophy' | undefined;
  format?: TournamentFormat | null | undefined;
  maxParticipants?: number | null | undefined;
  advanceMode?: AdvanceMode | null | undefined;
  startDate?: string | null | undefined;
};
export type CreateTournamentInput = TournamentInput;
export type UpdateTournamentInput = TournamentInput;
export type PageQuery = { page: number; limit: number };
export type JoinTournamentInput = { code: string };
export type CollaboratorInput = { enabled: boolean };
export type TransferTournamentInput = { memberId: string; confirm: true };
export type RemoveMemberInput = {
  reason: Exclude<MemberStatus, 'active'>;
  confirm: true;
  explanation?: string | undefined;
};
export type RemovalConsequences = {
  affectedPlayerIds: string[];
  cancelledMatchIds: string[];
  woMatchIds: string[];
  woTieIds: string[];
  confirmedMatchIdsPreserved: string[];
  regularResultsExcluded: boolean;
  classificationFrozen: boolean;
};
export type ConfirmTournamentInput = { confirm: true };
export type TournamentRow = {
  id: string;
  name: string | null;
  description: string | null;
  badge: 'generic' | 'shield' | 'trophy';
  format: TournamentFormat | null;
  max_participants: number | null;
  advance_mode: AdvanceMode | null;
  start_date: Date | null;
  status: TournamentStatus;
  publication_mode: 'legacy' | 'explicit';
  organizer_id: string;
  invite_code: string;
  created_at: Date;
  updated_at: Date;
  participant_count: number;
  completion_reason:
    'no_eligible_players' | 'sole_eligible_player' | 'final_resolved' | null;
};
export type TournamentConfiguration = Pick<
  TournamentRow,
  | 'name'
  | 'description'
  | 'badge'
  | 'format'
  | 'max_participants'
  | 'advance_mode'
  | 'start_date'
  | 'status'
  | 'publication_mode'
>;
export type MemberRow = {
  id: string;
  tournament_id: string;
  user_id: string;
  is_participant: boolean;
  is_collaborator: boolean;
  participation_status:
    'none' | 'unknown' | 'active' | 'withdrawn' | 'expelled' | 'disqualified';
  status: MemberStatus;
  created_at: Date;
  updated_at: Date;
  public_id: string;
  public_number: string;
  username: string;
  avatar_key?: string | null;
};
