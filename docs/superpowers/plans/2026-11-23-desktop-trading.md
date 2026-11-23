# Desktop-Handelsansicht

Die freigegebene Vorschau ist `work/desktop-statistiken-de-en.html` im übergeordneten Arbeitsordner.

- [x] Die eigenständige App verwendet bei breitem Fenster und präzisem Zeiger die bestehende Kursliste rechts. Trading.tsx steuert denselben Zustand für die fixierte und die mobile Kursliste. Trading.test.tsx prüft Moduswechsel und Dashboard.
- [x] MarketStatistics zeigt links die Marktkapitalisierung zuerst und lädt passende Kennzahlen für den ausgewählten Markt. Fehlende Werte, Datenquellenausfälle, Sprachwechsel und verspätete Antworten erhalten eigene Prüfungen.
- [x] LineEditor und PriceChart bearbeiten und zeichnen horizontale Linien und Trendlinien. Persistierte Einstellungen werden beim Laden geprüft. Alte Zeichnungen behalten ihre Standarddarstellung.
- [x] Desktop-Zeiträume erhalten kompakte Schaltflächen. Das Bestehende für Mobile und beide Einbettungen bleibt erhalten.
- [x] Tests, Frontend-Build, Backend-Build sowie die Konfiguration für den Veröffentlichungsworkflow auf main prüfen.
