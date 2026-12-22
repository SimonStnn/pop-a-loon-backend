# Documentation

## Entity Relationship Diagram

```mermaid
erDiagram
USER ||--o| COUNT : ""
USER ||--o{ COUNTHISTORY : "pops"
USER ||--o| SPAWNTOKEN : "next balloon"
USER }o--o| PARTY : "member of"
BALLOON ||--o{ COUNTHISTORY : "type"
BALLOON ||--o{ SPAWNTOKEN : "type"
PARTY ||--o{ COUNTHISTORY : "scored for"

USER {
    ObjectId _id PK
    string username "optional; needed for the leaderboard and parties"
    string email
    string recoveryHash "SHA-256 of the recovery code"
    ObjectId partyId FK
    date partyJoinedAt
    date partyLeftAt
    date updatedAt
}
COUNT["COUNT (total from before per-pop history)"] {
    ObjectId _id PK, FK "the user's id"
    int count
}
COUNTHISTORY["COUNTHISTORY (one per pop; the time is in _id)"] {
    ObjectId _id PK
    ObjectId user FK
    ObjectId type FK
    ObjectId partyId FK "party at the time of the pop"
}
BALLOON {
    ObjectId _id PK
    string name
    number value "points per pop"
    number spawn_chance
    object season "optional start and end day"
}
SPAWNTOKEN["SPAWNTOKEN (one per user, deleted when popped or expired)"] {
    ObjectId _id PK
    ObjectId userId FK "unique"
    ObjectId balloon FK
    string balloonName
    string nonce
    string token
    date spawnAt
    date expiresAt
}
PARTY {
    ObjectId _id PK
    string name
    string code "unique invite code"
    ObjectId hostId FK
}
```
