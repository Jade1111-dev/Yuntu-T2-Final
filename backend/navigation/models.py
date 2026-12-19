"""V2 wire contracts. Geographic and terminal-local coordinates are deliberately distinct."""

from typing import Annotated, Literal

from pydantic import BaseModel, ConfigDict, Field, field_validator, model_validator

Id = Annotated[str, Field(pattern=r"^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$")]
Label = Annotated[str, Field(min_length=1, max_length=100)]
XYZ = Annotated[list[float], Field(min_length=3, max_length=3)]


class Data(BaseModel):
    model_config = ConfigDict(extra="forbid", allow_inf_nan=False, strict=True)


class Geo(Data):
    lng: float = Field(ge=-180, le=180)
    lat: float = Field(ge=-90, le=90)


class Drive(Data):
    origin: Geo
    crs: Literal["GCJ-02"]
    share_with_amap: Literal[True]

    @field_validator("share_with_amap", mode="before")
    @classmethod
    def explicit_consent(cls, value):
        if value is not True:
            raise ValueError("Explicit consent required.")
        return value


class OutdoorLeg(Data):
    provider: Literal["amap"] = "amap"
    crs: Literal["GCJ-02"] = "GCJ-02"
    distance_m: int
    duration_s: int
    polyline: list[Geo]


class Leg(Data):
    edge_id: Id
    src: Id
    dst: Id
    kind: str
    from_floor: Id
    to_floor: Id
    points_m: list[XYZ]
    distance_m: float
    duration_s: int


class IndoorLeg(Data):
    airport: Id
    terminal: Id
    map_version: Id
    source: Literal["training", "surveyed"]
    distance_m: float
    duration_s: int
    segments: list[Leg]


class Floor(Data):
    id: Id
    name: Label
    model_sha256: str = Field(pattern=r"^[0-9a-f]{64}$")


class Entry(Data):
    id: Id
    name: Label
    node: Id
    dropoff: Geo | None = None
    handoff_radius_m: float | None = Field(default=None, gt=0, le=500)
    transfer_s: int = Field(ge=0, le=7200)
    step_free_transfer: bool = False


class Gate(Data):
    id: Id
    name: Label
    node: Id
    checkpoints: list[Id] = Field(min_length=1)


class Node(Data):
    floor: Id
    xyz_m: XYZ


class Edge(Data):
    id: Id
    src: Id
    dst: Id
    kind: Literal["walk", "elevator", "stairs", "escalator", "ramp"]
    via_m: list[XYZ] = Field(default_factory=list)
    distance_m: float = Field(ge=0, le=100000)
    extra_s: int = Field(default=0, ge=0, le=7200)
    both: bool = False
    step_free: bool = False
    open: bool = True


class Manifest(Data):
    schema_version: Literal[1]
    airport: Id
    terminal: Id
    source: Literal["training", "surveyed"]
    verified_by: Label | None = None
    frame: Literal["glTF-m-Y-up"]
    floors: list[Floor] = Field(min_length=1)
    nodes: dict[Id, Node]
    edges: list[Edge] = Field(min_length=1)
    entries: list[Entry] = Field(min_length=1)
    gates: list[Gate] = Field(min_length=1)

    @model_validator(mode="after")
    def check_graph(self):
        if self.source == "surveyed" and (
            not (self.verified_by or "").strip() or self.airport.upper() == "YGA"
        ):
            raise ValueError("Surveyed data must identify its reviewer and a real airport.")
        if self.source == "training" and any(e.dropoff for e in self.entries):
            raise ValueError("Never georeference a training entrance.")
        for group in (self.floors, self.edges, self.entries, self.gates):
            if len({x.id for x in group}) != len(group):
                raise ValueError("Duplicate ID.")
        floors = {f.id for f in self.floors}
        if any(n.floor not in floors for n in self.nodes.values()):
            raise ValueError("Unknown floor.")
        controlled = {node for gate in self.gates for node in [*gate.checkpoints, gate.node]}
        for entry in self.entries:
            if (entry.dropoff is None) != (entry.handoff_radius_m is None):
                raise ValueError("Each drop-off requires a surveyed handoff radius.")
            if entry.node not in self.nodes or entry.node in controlled:
                raise ValueError("Unknown entrance.")
        for gate in self.gates:
            stops = [*gate.checkpoints, gate.node]
            if len(set(stops)) != len(stops) or not set(stops) <= self.nodes.keys():
                raise ValueError("Check the gate and mandatory checkpoints.")
        for e in self.edges:
            if e.src not in self.nodes or e.dst not in self.nodes or e.src == e.dst:
                raise ValueError("Invalid endpoints.")
            cross = self.nodes[e.src].floor != self.nodes[e.dst].floor
            if cross and (e.kind == "walk" or e.via_m):
                raise ValueError("Define explicit landings for floor changes.")
            if e.step_free and e.kind in {"escalator", "stairs"}:
                raise ValueError("Invalid step-free edge.")
            if not e.distance_m and not e.extra_s:
                raise ValueError("Zero-cost traversal.")
        return self
