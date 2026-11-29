# Documentation

## Entity Relationship Diagram

```mermaid
erDiagram
USER ||--o| COUNT : ""
USER ||--o{ COUNTHISTORY : ""
BALLOON ||--o{ COUNTHISTORY : ""

USER {
    string id PK
    string name
    string email
    date updated_at
}
COUNT["COUNT (depricated)"] {
    string id PK, FK
    int count
    date updated_at
}
COUNTHISTORY {
    string id PK
    string user FK
    int type
}
BALLOON {
    string id PK
    string name
    int value
    float spawn_chance
    string description
    object season
}
```

`value` is the pop reward: each pop adds this many points to the user's count.
`description` and `season` are exposed through `GET /api/configuration/balloons`
so clients can show balloon details without duplicating that data.
