// Document model.

export type RelationshipType =
  | "ONE_TO_MANY_IDENTIFYING"
  | "ONE_TO_MANY_IDENTIFYING_SOLID"
  | "ONE_TO_MANY_NON_IDENTIFYING"
  | "ONE_TO_MANY_OPTIONAL"
  | "ONE_TO_ONE_IDENTIFYING"
  | "ONE_TO_ONE_IDENTIFYING_SOLID"
  | "ONE_TO_ONE_NON_IDENTIFYING"
  | "ONE_TO_ONE_OPTIONAL";

export type Cardinality = "one" | "many";

export interface Column {
  id: string;
  name: string;
  logicalName?: string;
  type: string;
  size: string;
  isPK: boolean;
  isFK: boolean;
  isNN: boolean;
  isUnique: boolean;
  refEntityId?: string;
  refColumnId?: string;
  defaultValue?: string;
  comment?: string;
  autoIncrement?: boolean;
  /**
   * The relationship (= FK constraint) this FK column belongs to. Columns of one constraint share it; their
   * order in the constraint follows the parent's PK order (`refColumnId`). Absent in files from older versions
   * (see `linkLegacyFks`).
   */
  fkRelationshipId?: string;
}

/** Referential action of a FK constraint. Absent = the database default (NO ACTION). */
export type FkAction = "NO ACTION" | "RESTRICT" | "CASCADE" | "SET NULL" | "SET DEFAULT";

export interface Entity {
  id: string;
  name: string;
  logicalName: string;
  description: string;
  color: string;
  columns: Column[];
  /** Barker-style subtype partitions drawn inside the supertype. */
  subtypeGroups?: SubtypeGroup[];
  /** Database schema (PostgreSQL schema / MySQL database); empty = the connection's default. */
  schema?: string;
  /** UNIQUE constraints over one or more of the entity's own columns (single-column ones may also use `isUnique`). */
  uniques?: UniqueConstraint[];
  /** CHECK constraints (the expression is written as SQL). */
  checks?: CheckConstraint[];
  /** Indexes; column order matters. */
  indexes?: TableIndex[];
}

export interface UniqueConstraint {
  id: string;
  /** constraint name; empty = generated (`uq_<table>_<columns>`) */
  name?: string;
  columnIds: string[];
}

export interface CheckConstraint {
  id: string;
  /** constraint name; empty = generated (`ck_<table>_<n>`) */
  name?: string;
  /** SQL boolean expression, e.g. `price >= 0` */
  expression: string;
}

export interface IndexColumn {
  columnId: string;
  desc?: boolean;
  /** MySQL prefix length for TEXT / BLOB / long VARCHAR columns (`col(20)`); ignored for PostgreSQL */
  length?: number;
}

export interface TableIndex {
  id: string;
  /** index name; empty = generated (`ix_<table>_<columns>`) */
  name?: string;
  unique?: boolean;
  columns: IndexColumn[];
}

/** A subtype nested in its supertype; it inherits the supertype's identifier. */
export interface Subtype {
  id: string;
  name: string;
  logicalName: string;
  columns: Column[];
}

/**
 * One classification of a supertype (e.g. "회원구분").
 * `exclusive`: an instance belongs to at most one subtype of this group (배타) vs. several (포함).
 * Several groups on one entity are independent classifications of the same instance.
 */
export interface SubtypeGroup {
  id: string;
  /** Label of the partition, usually the discriminator attribute (e.g. "회원구분"). */
  name: string;
  exclusive: boolean;
  subtypes: Subtype[];
}

export type AnchorSide = "top" | "right" | "bottom" | "left";

export interface Anchor {
  side: AnchorSide;
  /** 0..1 offset along the side */
  offset: number;
}

/** Manual bend of an orthogonal relationship line (flow-space deltas). */
export interface MidOffset {
  /** channel shift along x (axis "x") */
  x: number;
  /** channel shift along y (axis "y") */
  y: number;
  /** absolute override of the source leg coordinate */
  sourceLeg?: number;
  /** absolute override of the target leg coordinate */
  targetLeg?: number;
}

export interface Relationship {
  id: string;
  sourceId: string;
  targetId: string;
  type: RelationshipType;
  parentOptional?: boolean;
  childOptional?: boolean;
  childCardinality?: Cardinality;
  identifying?: boolean;
  sourceAnchor?: Anchor;
  targetAnchor?: Anchor;
  midOffset?: MidOffset;
  /** The line starts at this subtype box inside the source entity. */
  sourceSubtypeId?: string;
  /** The line ends at this subtype box inside the target entity; FK columns go into that subtype. */
  targetSubtypeId?: string;
  /**
   * Relationships sharing this id are mutually exclusive (Barker arc): an instance of the common
   * child takes part in only one of them. Drawn as an arc across the lines at the child end.
   */
  exclusiveArcId?: string;
  /** FK constraint actions (the relationship is the FK constraint of its child columns) */
  onDelete?: FkAction;
  onUpdate?: FkAction;
}

export interface RelationshipEnds {
  sourceSubtypeId?: string;
  targetSubtypeId?: string;
}

export interface Memo {
  id: string;
  text: string;
  x: number;
  y: number;
  width: number;
  height: number;
  color: string;
}

export interface Position {
  x: number;
  y: number;
}

export type NodePositions = Record<string, Position>;

export interface Doc {
  entities: Entity[];
  relationships: Relationship[];
  nodePositions: NodePositions;
  memos: Memo[];
}

/** Serialized file format (`version: "1.0"`). */
export interface DiagramFile {
  version: string;
  entities: { entity: Entity; position: Position }[];
  relationships: Relationship[];
  memos?: Memo[];
}

export interface RelationshipSides {
  parentOptional: boolean;
  childOptional: boolean;
  childCardinality: Cardinality;
  identifying: boolean;
}

export type EditorKind = "entity" | "relationship" | "memo";
