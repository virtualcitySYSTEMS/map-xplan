# @vcmap/xplan

> Part of the [VC Map Project](https://github.com/virtualcitySYSTEMS/map-ui)

## Überblick

Das `xplan` Plugin ermöglicht eine einfache Visualisierung von XPlanung B-Plänen.
Hierfür kann ein XPlanung-Backend eingebunden werden.
Unterstützte XPlanung-Backends:

- xPlanBox

Unterstützte XPlanung-Versionen:

- 5.2
- 5.3
- 5.4
- 6.0

### Wichtigste Funktionen

- **Filteroptionen**: Über die Benutzeroberfläche können verschiedene Filter gesetzt werden um die aufgelisteten B-Pläne einzugrenzen.
- **Übersichtliche Benutzeroberfläche**: Über die Registerkarte "Überblick" können die gefilterten Pläne durchsucht und einzelne Pläne der Karte hinzuzufügt werden.
  Die Registerkarte "Hinzugefügte Pläne" ermöglicht das Arbeiten mit den ausgewählten Plänen.
- **2D-Visualisierung**: Zu jedem Plan kann über den dazugehörigen WMS die Rasterrepräsentation abgerufen werden.
- **3D-Visualisierung**: Pläne mit Vektorrepräsentation können auch dreidimensional dargestellt werden.
  Die 3D-Darstellung beschränkt sich auf die Baufenster.
- **Ausblenden von Bestandsgebäuden**: In der 3D-Karte können Bestandsgebäude für einzelne Pläne ausgeblendet werden.

> **Hinweis**: Das gleichzeitige Ausblenden von Bestandsgebäuden für viele Pläne (ca. 10–15+) kann die Grafikkarte überlasten und zum Abstürzen der 3D-Karte führen. Diese Funktion daher sparsam einsetzen und nicht für zu viele Pläne gleichzeitig aktivieren.

## Konfiguration

| Option               | Typ                                      | Default                              | Beschreibung                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| -------------------- | ---------------------------------------- | ------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| projection           | `ProjectionOptions`                      | [siehe unten](#projectionoptions)    | Koordinatenreferenzsystem des Backends                                                                                                                                                                                                                                                                                                                                                                                                        |
| bpPlanListAttribute  | `'name' \| 'nummer'`                     | `'name'`                             | Attribut, nach dem die B-Pläne in der Übersicht sortiert und angezeigt werden                                                                                                                                                                                                                                                                                                                                                                 |
| planKeyAttribute     | `'xplanMgrPlanId' \| 'nummer'`           | `'xplanMgrPlanId'`                   | Attribut, über das die hinzugefügten Pläne im [Plugin-Zustand](#plugin-zustand-url) (z. B. in Links) identifiziert werden. `xplanMgrPlanId` (ID im XPlanManager) ist eindeutig, ändert sich aber bei einem erneuten Import des Plans. `nummer` (Plannummer) ist auch außerhalb der XPlanBox bekannt, z. B. in einem GIS, das Links auf die Karte erzeugt, aber nicht zwingend eindeutig: Es werden dann alle Pläne mit dieser Nummer geladen. |
| xplanBoxUrl          | `string`                                 | `''`                                 | URL zum XPlanBox-Backend. **Erforderlich**.                                                                                                                                                                                                                                                                                                                                                                                                   |
| xplanBoxServicePaths | `XplanBoxServicePaths`                   | [siehe unten](#xplanboxservicepaths) | Web-Kontextpfade der XPlanBox-Dienste relativ zu `xplanBoxUrl`. Abhängig von der Installation.                                                                                                                                                                                                                                                                                                                                                |
| xplanBoxServices     | `Array<'pre' \| 'current' \| 'archive'>` | `['pre', 'current']`                 | Liste der zu verwendenden XPlanBox-Services (pre = Vorentwurf, current = aktuell, archive = archiviert). Reihenfolge beeinflusst Zeichenreihenfolge der Layer und Reihenfolge der Listen in 'Übersicht' und 'Hinzugefügte Pläne'.                                                                                                                                                                                                             |
| filterInitiallyOpen  | `boolean`                                | `true`                               | Gibt an, ob das Filterfenster beim initialen Aktivieren des Plugins geöffnet ist                                                                                                                                                                                                                                                                                                                                                              |
| additionalStyles3d   | `string[]`                               | `[]`                                 | Liste zusätzlicher Styles, die für die Darstellung der Baufenster zur Verfügung stehen. Müssen in der app config konfiguriert und hier anhand des Namens verlinkt werden.                                                                                                                                                                                                                                                                     |
| defaultStyle3d       | `Style3dOptions`                         | [siehe unten](#style3doptions)       | Name des Standard-3D-Styles für die Darstellung der Baufenster, pro Service                                                                                                                                                                                                                                                                                                                                                                   |

| cubeCreationOptions | `CubeCreationOptions` | [siehe unten](#cubecreationoptions) | Optionen für die Erstellung der 3D-Baufenster |
| vegetationCreationOptions | `Array<`[VegetationCreationOptions](#vegetationcreationoptions)`>` | `[]` | Optionen für die Erstellung der 3D-Vegetationsobjekte. Für jeden Gegenstand kann ein 3D-Modell konfiguriert werden. Unterstützt werden nur Punktobjekte. |
| minZIndex | `number` | `10` | Minimaler z-Index für die Darstellung der 2D-WMS-Layer. |

### ProjectionOptions

| Option | Typ      | Default                                               | Beschreibung                            |
| ------ | -------- | ----------------------------------------------------- | --------------------------------------- |
| epsg   | `string` | `'EPSG:25832'`                                        | EPSG-Code des Koordinatensystems        |
| proj4  | `string` | `'+proj=utm +zone=32 +ellps=GRS80 +units=m +no_defs'` | Proj4-Definition des Koordinatensystems |

### Style3dOptions

| Option  | Default                          | Beschreibung                           |
| ------- | -------------------------------- | -------------------------------------- |
| pre     | `'xplan-baufeld-InAufstellung'`  | Standard-Stil für Pläne in Aufstellung |
| current | `'xplan-baufeld-Rechtskraeftig'` | Standard-Stil für rechtskräftige Pläne |
| archive | `'xplan-baufeld-Archiviert'`     | Standard-Stil für archivierte Pläne    |

### XplanBoxServicePaths

Die Dienst-URLs setzen sich aus `xplanBoxUrl`, dem hier konfigurierten Kontextpfad und dem festen Dienstnamen zusammen, z. B. `<xplanBoxUrl>/<synWfs>/services/xplansynwfs`. Die Standardwerte entsprechen den offiziellen Docker-Images der XPlanBox. Wird die XPlanBox mit den Namen der Webmodule installiert (seit Version 7.2 `xplan-services-*`), müssen die Pfade angepasst werden. Die korrekten Pfade sind z. B. auf der Startseite der XPlanBox verlinkt. Ein Query-String in `xplanBoxUrl` (z. B. `https://proxy.example/xplanbox?key=abc` für Routing-Parameter eines Proxys) bleibt erhalten und wird an alle Dienstanfragen angehängt. Da `xplanBoxUrl` Teil der öffentlichen App-Konfiguration ist, eignet sich das nicht für Secrets (z.B. Authentifizierungsdaten).

| Option | Default          | Alternative (Webmodul-Namen) | Beschreibung                |
| ------ | ---------------- | ---------------------------- | --------------------------- |
| synWfs | `'xplansyn-wfs'` | `'xplan-services-wfs-syn'`   | Kontextpfad des XPlanSynWFS |
| wfs    | `'xplan-wfs'`    | `'xplan-services-wfs'`       | Kontextpfad des XPlanWFS    |
| wms    | `'xplan-wms'`    | `'xplan-services-wms'`       | Kontextpfad des XPlanWMS    |

### CubeCreationOptions

| Option                  | Typ                                                         | Default                                            | Beschreibung                                                                                                                           |
| ----------------------- | ----------------------------------------------------------- | -------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------- |
| storeyAttributePriority | `Array<'Z' \| 'Zmax' \| 'Zmin' \| 'Zzwingend' \| 'Z_Ausn'>` | `['Z', 'Zmax', 'Zmin', 'Zzwingend', 'Z_Ausn']`     | Prioritätsliste der Geschossattribute zur Bestimmung der Anzahl der Geschosse                                                          |
| heightAttributePriority | `Array<'h' \| 'hMax' \| 'hMin' \| 'hZwingend'>`             | `['h', 'hMax', 'hMin', 'hZwingend']`               | Prioritätsliste der Höhenattribute zur Bestimmung der Gebäudehöhe                                                                      |
| bezugspunktPriority     | `BezugspunktConfig[]`                                       | [siehe unten](#bezugspunkt-konfiguration-standard) | Prioritätsliste der Bezugspunkte zur Interpretation der Höhenangaben                                                                   |
| defaultStoreyHeight     | `number`                                                    | `3`                                                | Standard-Geschosshöhe in Metern, falls keine Höhenangaben vorhanden sind                                                               |
| terrainLevelMethod      | `'min' \| 'max' \| 'average'`                               | `'average'`                                        | Methode zur Bestimmung der Geländehöhe (min = Niedrigster Geländepunkt, max = Höchster Geländepunkt, average = Mittlerer Geländepunkt) |

### Bezugspunkt-Konfiguration (Default)

Die Default-Prioritätsliste für `bezugspunktPriority` enthält folgende Werte:

```json
[
  { "bezugspunkt": "EMPTY", "relation": "height" },
  { "bezugspunkt": "5000", "relation": "height" },
  { "bezugspunkt": "6000", "relation": "height" },
  { "bezugspunkt": "6500", "relation": "height" },
  { "bezugspunkt": "1000", "relation": "height" },
  { "bezugspunkt": "2000", "relation": "height" },
  { "bezugspunkt": "3000", "relation": "height" },
  { "bezugspunkt": "3500", "relation": "height" },
  { "bezugspunkt": "4500", "relation": "groundFloor" },
  { "bezugspunkt": "4000", "relation": "groundFloor" },
  { "bezugspunkt": "5500", "relation": "terrain" },
  { "bezugspunkt": "6600", "relation": "terrain" }
]
```

Verfügbare Bezugspunkte:

- `EMPTY`: Keine Angabe
- `1000`: Traufhöhe
- `2000`: Firsthöhe
- `3000`: Oberkante
- `3500`: Lichte Höhe
- `4000`: Sockelhöhe
- `4500`: Erdgeschoss-Fußbodenhöhe
- `5000`: Höhe baulicher Anlagen
- `5500`: Unterkante
- `6000`: Gebäudehöhe
- `6500`: Wandhöhe
- `6600`: Geländeoberkante

Verfügbare Relationen:

- `height`: Absolute Höhe
- `groundFloor`: Relativ zum Erdgeschoss
- `terrain`: Relativ zum Gelände

### VegetationCreationOptions

| Option      | Typ                                 | Beschreibung                                                                                                  |
| ----------- | ----------------------------------- | ------------------------------------------------------------------------------------------------------------- |
| gegenstand  | `Gegenstand`                        | Art der Vegetation (siehe unten)                                                                              |
| modelUrl    | `string`                            | URL zum 3D-Modell, das für diesen Gegenstand verwendet werden soll                                            |
| rechtsstand | `Array<'1000' \| '2000' \| '3000'>` | Rechtsstandwerte, für die dieses Modell angezeigt wird (1000 = Geplant, 2000 = Bestehend, 3000 = Fortfallend) |

Unterstützte `Gegenstand`-Werte:

- `1000`: Bäume
- `1100`: Kopfbäume
- `2000`: Sträucher

## Plugin-Zustand (URL)

Das Plugin schreibt seinen Zustand in den App-Zustand, sodass er z. B. über einen geteilten Link (`@vcmap/create-link`) wiederhergestellt werden kann. Da der Zustand auch in die URL geschrieben wird, werden kurze Schlüssel verwendet. Standardwerte werden nicht geschrieben.

| Schlüssel | Typ                                                          | Default      | Beschreibung                                                                                                                                                                                                                                                                                                                                                                                         |
| --------- | ------------------------------------------------------------ | ------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| p         | `Partial<Record<'pre' \| 'current' \| 'archive', string[]>>` | `{}`         | Schlüssel der hinzugefügten Pläne pro Service, je nach [`planKeyAttribute`](#konfiguration) die ID im XPlanManager (Standard) oder die Plannummer. Pläne von Services, die nicht in `xplanBoxServices` konfiguriert sind, werden ignoriert. Für nicht gefundene oder nicht ladbare Pläne wird ein Hinweis angezeigt; sie werden nicht in den Zustand übernommen. Zahlen werden ebenfalls akzeptiert. |
| t         | `'overview' \| 'added'`                                      | `'overview'` | Aktive Registerkarte                                                                                                                                                                                                                                                                                                                                                                                 |
| w         | `boolean`                                                    | `false`      | Gibt an, ob das Plugin-Fenster beim Start geöffnet ist                                                                                                                                                                                                                                                                                                                                               |
| c         | `boolean`                                                    | `false`      | Gibt an, ob die 3D-Layer (Baufenster) aller hinzugefügten Pläne aktiviert werden. Wird nur geschrieben, wenn alle verfügbaren 3D-Layer aktiv sind.                                                                                                                                                                                                                                                   |
| z         | `boolean`                                                    | `false`      | Zoomt beim Start auf die Ausdehnung der wiederhergestellten Pläne und überschreibt damit den Viewpoint des Links. Wird nur gelesen, nie geschrieben.                                                                                                                                                                                                                                                 |

Beispiel:

```json
{
  "p": { "current": ["980", "1230"] },
  "t": "added",
  "w": true,
  "c": true,
  "z": true
}
```

### Beispiel-URL

Der App-Zustand wird als JSON-Array im URL-Parameter `state` übergeben. Der Plugin-Zustand steht dabei im fünften Eintrag als `[pluginName, state]`. Der Viewpoint (erster Eintrag) ist hier mit `0` ausgelassen, sodass mit `z: true` auf die wiederhergestellten Pläne gezoomt wird. Der Plugin-Zustand wird nur angewendet, wenn die ID des Moduls, in dem das Plugin konfiguriert ist, im dritten Eintrag aufgeführt ist (`<moduleId>` ersetzen).

Lesbare Form des `state`-Parameters:

```
https://example.com/map/?state=[0,0,["<moduleId>"],[],[["@vcmap/xplan",{"p":{"current":["980","1230"]},"t":"added","w":true,"c":true,"z":true}]],0,[]]
```

URL-kodiert:

```
https://example.com/map/?state=%5B0%2C0%2C%5B%22%3CmoduleId%3E%22%5D%2C%5B%5D%2C%5B%5B%22%40vcmap%2Fxplan%22%2C%7B%22p%22%3A%7B%22current%22%3A%5B%22980%22%2C%221230%22%5D%7D%2C%22t%22%3A%22added%22%2C%22w%22%3Atrue%2C%22c%22%3Atrue%2C%22z%22%3Atrue%7D%5D%5D%2C0%2C%5B%5D%5D
```
