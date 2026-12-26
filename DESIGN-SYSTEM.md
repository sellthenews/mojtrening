# System projektowy MójTrening (v40)

Standard dla **MójTrening i wszystkich przyszłych aplikacji**. Jedna spójna specyfikacja zamiast luźnego „niech będzie ładnie”.
Tokeny są zdefiniowane w jednym miejscu: blok `v40 — System projektowy` w `index.html`.

## 1. Baza: Apple Human Interface Guidelines
- **Użyteczność przede wszystkim**: czytelna hierarchia, jeden główny przycisk akcji na ekranie, przewidywalne położenie nawigacji (dolny pasek 5 zakładek).
- **Dostępność (WCAG 2.1 AA)**:
  - kontrast tekstu co najmniej **4,5:1** (duży tekst co najmniej 3:1) w obu motywach;
  - białe napisy na wypełnieniu akcentowym tylko na ciemnym teal `--acc-strong: #0F766E` (5,47:1) i jego hover `#115E59` (7,58:1); sukces `--ok-strong: #15803D` (5,02:1);
  - pola dotyku co najmniej **44 × 44 px** (`--touch`); kontrolki formularzy 48 px, główne przyciski 52 px;
  - widoczny fokus klawiatury `:focus-visible` (obrys 2 px, odstęp 2 px);
  - link „Przejdź do treści”, `aria-current="page"` w nawigacji, `aria-pressed` na przełącznikach, modale jako `role="dialog" aria-modal="true"` z pułapką fokusu, zamykaniem klawiszem Escape i powrotem fokusu.

## 2. Odstępy: jedna skala 4 px (Fluent 2 / Atlassian / IBM Carbon)
Nie mieszamy skal. Każdy odstęp, padding i margines pochodzi z tej skali:

| Token | Wartość | Typowe użycie |
|---|---|---|
| `--space-1` | 4 px | odstęp wewnątrz przełączników, drobne przerwy |
| `--space-2` | 8 px | odstęp między elementami w grupie, padding małych przycisków |
| `--space-3` | 12 px | odstęp między kartami na mobile, padding kontrolek |
| `--space-4` | 16 px | margines ekranu na mobile, padding kart |
| `--space-5` | 20 px | padding większych kart i okien |
| `--space-6` | 24 px | margines ekranu na tablecie, odstęp sekcji |
| `--space-8` | 32 px | margines ekranu na desktopie |
| `--space-10` | 40 px | duże odstępy sekcji |
| `--space-12` | 48 px | największe odstępy, odstępy układu |

Promienie: `--radius-sm` 8 px, `--radius-md` 12 px, `--radius-lg` 16 px, `--radius-xl` 20 px, `--radius-full` 999 px (pigułki).

## 3. Typografia
Skala: `--text-xs` 12/16, `--text-sm` 13/18, `--text-md` 15/20 (tekst podstawowy), `--text-base` 16/24, `--text-lg` 17/24, `--text-xl` 20/26 (tytuły), `--text-2xl` 24/30, `--text-display` 40/44 (stoper przerwy).
Grubości: 600 / 700 / 800. Krój systemowy (San Francisco / Roboto / Segoe UI). Tekst nie jest ucinany bez potrzeby; etykiety przełączników zawsze w całości.

## 4. Układ adaptacyjny: Material 3
| Klasa okna | Szerokość | Kontener | Margines boczny | Listy kart |
|---|---|---|---|---|
| Compact | < 600 px | 100% | 16 px | 1 kolumna |
| Medium | 600–1024 px | 720 px | 24 px | 2 kolumny |
| Expanded | > 1024 px | 1080 px | 32 px | 3 kolumny |

Na mobile nagłówek zawija się do dwóch wierszy: logo i nazwa u góry, przełączniki **PL / EN**, **SW / Jasny** i „Zaloguj” w drugim wierszu, wszystkie w pełni widoczne od 360 px. Komunikaty (toast) pojawiają się zawsze pod nagłówkiem (`--header-h`), żeby nie zasłaniały przełączników.
Okna (sheet) na tablecie i desktopie są wyśrodkowane, maks. 560 px, z promieniem `--radius-xl`.

## 5. Siatki: Ant Design
- Listy kart: siatka 12 kolumn (2 kolumny na medium) i 24 kolumn (3 kolumny na expanded), równe odstępy z tej samej skali 4 px.
- Ekran startowy na desktopie: siatka 24 kolumn, treść główna 16/24 + panel boczny 8/24.
- Panele i formularze wyrównane do kolumn siatki, bez przypadkowych szerokości.

## 6. Motywy: SW (ciemny) i Jasny
- Przełącznik w nagłówku: **SW** / **Jasny** (oraz Konto → Ustawienia). Wybór jest zapamiętywany.
- **SW**: ciemne tło, akcent teal, styl sygnaturowy.
- **Jasny**: jasne tło, ciemny tekst, ten sam akcent teal.
- Te same tokeny odstępów, typografii, promieni i rozmiarów w obu motywach; różnią się tylko kolory. Każdy motyw musi spełniać WCAG AA.
- Języki: **PL** / **EN**, przełącznik obok motywu.

## 7. Zasady dla nowych ekranów i aplikacji
1. Używaj wyłącznie tokenów (odstępy, promienie, czcionki, dotyk). Żadnych wartości spoza skali.
2. Każdy element klikalny ma co najmniej 44 × 44 px.
3. Sprawdź kontrast w obu motywach.
4. Sprawdź 360, 390, 768 i 1280 px: brak poziomego przewijania, brak uciętych etykiet.
5. Na końcu zrób audyt spójności wszystkich ekranów i komponentów.
