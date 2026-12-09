import * as Location from 'expo-location';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { fetchGoogleCityPhoto } from './placesPhotoService';
import {
  resolvePointCoordinates,
  buildDistanceMatrix,
  solveTwoOptTSP,
  GeoPoint,
} from './routeOptimization';
import { getGoogleApiKey, getWeatherApiKey } from './config';

const WEATHER_API_KEY = getWeatherApiKey();
const GOOGLE_API_KEY = getGoogleApiKey();

export interface TripDay {
  day: number;
  title: string;
  attractions: string[];
}

export interface ProposedTrip {
  startDate: string;
  endDate: string;
  durationDays: number;
  isDayTrip?: boolean;
  /** Skąd pochodzą dane pogodowe: prognoza z API albo brak prognozy (wtedy brak temperatury). */
  weatherSource?: 'forecast' | 'unavailable';
  /** Średnia temperatura maksymalna z prognozy - tylko gdy weatherSource === 'forecast'. */
  estimatedTemp?: number;
  condition?: string;
  /** Obłożenie wyliczone z liczby opinii Google - tylko gdy udało się je pobrać. */
  crowdLevel?: string;
  itinerary: TripDay[];
}

export interface LiveDestination {
  id: string;
  city: string;
  country: string;
  lat: number;
  lon: number;
  coverImage: string;
  shortDescription: string;
  shortDescriptionEn?: string;
  transportCode: string;
  distanceKm?: number;
  recommendedTransport?: 'flight' | 'train' | 'car';
  proposedTrip?: ProposedTrip;
  weather?: { temp: number; condition: string; icon: string };
  // ETAP 1 & ETAP 3 (Notatki Inżynierskie):
  nearestAirport?: string;
  hasPredefinedPlan: boolean;
  flightDate?: string;
  isOffTheBeatenPath?: boolean;
  isDayTrip?: boolean;
}

/** Pamięć ostatnich propozycji Eksploruj (v5: bez zdjęć zastępczych i bez zmyślonej pogody). */
export const EXPLORE_CACHE_KEY = '@destivo_cached_explore_recommendations_v5';
export const LEGACY_EXPLORE_CACHE_KEYS = [
  '@destivo_cached_explore_recommendations_v1',
  '@destivo_cached_explore_recommendations_v2',
  '@destivo_cached_explore_recommendations_v3',
  // v4 mogła zawierać zmyślone temperatury z trybu bez prognozy
  '@destivo_cached_explore_recommendations_v4',
];

// BAZA DANYCH - TYLKO LOKALIZACJE (Reszta dociągana na żywo z API)
export const DESTINATION_POOL: Omit<LiveDestination, 'proposedTrip' | 'weather' | 'distanceKm' | 'recommendedTransport' | 'hasPredefinedPlan' | 'nearestAirport' | 'flightDate'>[] = [
  // --- ORYGINALNE 7 MIAST ---
  { id: 'rome_01', city: 'Rzym', country: 'Włochy', lat: 41.9028, lon: 12.4964, coverImage: '', shortDescription: 'Wieczne Miasto. Idealne na wyjazd, gdzie historia antyczna przeplata się z najlepszą kuchnią świata.',
    shortDescriptionEn: 'The Eternal City, where ancient history meets some of the world\'s best cuisine.', transportCode: 'ROM' },
  { id: 'bcn_01', city: 'Barcelona', country: 'Hiszpania', lat: 41.3851, lon: 2.1734, coverImage: '', shortDescription: 'Zjawiskowa architektura Gaudiego, relaks na plaży i tętniące życiem uliczki. Katalonia w pełnej krasie.',
    shortDescriptionEn: 'Gaudi architecture, relaxing beaches and lively streets in the heart of Catalonia.', transportCode: 'BCN' },
  { id: 'par_01', city: 'Paryż', country: 'Francja', lat: 48.8566, lon: 2.3522, coverImage: '', shortDescription: 'Światowa stolica miłości i sztuki. Miasto świateł zaprasza na spacery wzdłuż Sekwany i świeże rogaliki.',
    shortDescriptionEn: 'The city of lights and art, perfect for walks along the Seine and fresh croissants.', transportCode: 'PAR' },
  { id: 'lon_01', city: 'Londyn', country: 'Wielka Brytania', lat: 51.5074, lon: -0.1278, coverImage: '', shortDescription: 'Wielokulturowa metropolia, w której historia spotyka się z nowoczesnością na każdym kroku.',
    shortDescriptionEn: 'A multicultural metropolis where history meets modern life at every turn.', transportCode: 'LON' },
  { id: 'ath_01', city: 'Ateny', country: 'Grecja', lat: 37.9838, lon: 23.7275, coverImage: '', shortDescription: 'Kolebka zachodniej cywilizacji. Poczuj starożytny klimat przechadzając się u stóp Akropolu.',
    shortDescriptionEn: 'The cradle of Western civilization, with the ancient atmosphere of the Acropolis.', transportCode: 'ATH' },
  { id: 'krk_01', city: 'Kraków', country: 'Polska', lat: 50.0614, lon: 19.9366, coverImage: '', shortDescription: 'Historyczna stolica Polski. Odkryj sekrety dawnych królów i poczuj niezwykły klimat Kazimierza.',
    shortDescriptionEn: 'Poland\'s historic capital, full of royal history and the unique atmosphere of Kazimierz.', transportCode: 'KRK' },
  { id: 'prag_01', city: 'Praga', country: 'Czechy', lat: 50.0755, lon: 14.4378, coverImage: '', shortDescription: 'Magiczna stolica pełna gotyckich wież, urokliwych uliczek i najlepszego na świecie piwa.',
    shortDescriptionEn: 'A magical capital filled with Gothic towers, charming streets and excellent beer.', transportCode: 'PRG' },

  // --- NOWE 23 MIASTA (ŁĄCZNIE 30) ---
  {
    id: 'vie_01', city: 'Wiedeń', country: 'Austria', lat: 48.2082, lon: 16.3738, 
    coverImage: '', 
    shortDescription: 'Zanurz się w klasycznej muzyce, wypij wiedeńską kawę i podziwiaj majestatyczne pałace Habsburgów.',
    shortDescriptionEn: 'Classical music, Viennese coffee and majestic Habsburg palaces.', transportCode: 'VIE'
  },
  {
    id: 'bud_01', city: 'Budapeszt', country: 'Węgry', lat: 47.4979, lon: 19.0402, 
    coverImage: '', 
    shortDescription: 'Perła Dunaju. Zrelaksuj się w słynnych termach i daj się porwać nocnemu życiu w ruin barach.',
    shortDescriptionEn: 'The Pearl of the Danube, famous for thermal baths and ruin bars.', transportCode: 'BUD'
  },
  {
    id: 'ber_01', city: 'Berlin', country: 'Niemcy', lat: 52.5200, lon: 13.4050, 
    coverImage: '', 
    shortDescription: 'Miasto, które nigdy nie śpi. Alternatywna sztuka, bogata historia i najlepsza scena techno w Europie.',
    shortDescriptionEn: 'A city that never sleeps, with alternative art, history and a legendary techno scene.', transportCode: 'BER'
  },
  {
    id: 'lis_01', city: 'Lizbona', country: 'Portugalia', lat: 38.7223, lon: -9.1393, 
    coverImage: '', 
    shortDescription: 'Słoneczna stolica na siedmiu wzgórzach. Przejedź się żółtym tramwajem i skosztuj słodkich pasteis de nata.',
    shortDescriptionEn: 'A sunny capital of seven hills, yellow trams and delicious pasteis de nata.', transportCode: 'LIS'
  },
  {
    id: 'mad_01', city: 'Madryt', country: 'Hiszpania', lat: 40.4168, lon: -3.7038, 
    coverImage: '', 
    shortDescription: 'Tętniące życiem serce Hiszpanii, pełne sztuki (muzeum Prado), tapas i królewskiego rozmachu.',
    shortDescriptionEn: 'Spain\'s lively heart, filled with art, tapas and royal grandeur.', transportCode: 'MAD'
  },
  {
    id: 'ams_01', city: 'Amsterdam', country: 'Holandia', lat: 52.3676, lon: 4.9041, 
    coverImage: '', 
    shortDescription: 'Malownicze kanały, setki rowerów i dzieła Van Gogha. Miasto wolności i pięknej architektury.',
    shortDescriptionEn: 'Picturesque canals, hundreds of bicycles and masterpieces by Van Gogh.', transportCode: 'AMS'
  },
  {
    id: 'cph_01', city: 'Kopenhaga', country: 'Dania', lat: 55.6761, lon: 12.5683, 
    coverImage: '', 
    shortDescription: 'Skandynawski design, urokliwy port Nyhavn i królewskie pałace. Poznaj prawdziwe duńskie hygge.',
    shortDescriptionEn: 'Scandinavian design, the charming Nyhavn harbour and Danish hygge.', transportCode: 'CPH'
  },
  {
    id: 'mxp_01', city: 'Mediolan', country: 'Włochy', lat: 45.4642, lon: 9.1900, 
    coverImage: '', 
    shortDescription: 'Światowa stolica mody i designu. Monumentalna katedra Duomo robi niesamowite wrażenie.',
    shortDescriptionEn: 'The global capital of fashion and design, dominated by the monumental Duomo.', transportCode: 'MXP'
  },
  {
    id: 'vce_01', city: 'Wenecja', country: 'Włochy', lat: 45.4408, lon: 12.3155, 
    coverImage: '', 
    shortDescription: 'Romantyczne kanały, gondole i zachwycające pałace odbijające się w wodzie. Jedyne takie miejsce na Ziemi.',
    shortDescriptionEn: 'Romantic canals, gondolas and magnificent palaces reflected in the water.', transportCode: 'VCE'
  },
  {
    id: 'dbv_01', city: 'Dubrownik', country: 'Chorwacja', lat: 42.6507, lon: 18.0944, 
    coverImage: '', 
    shortDescription: 'Perła Adriatyku. Spaceruj po potężnych murach miejskich, znanych na całym świecie dzięki Grze o Tron.',
    shortDescriptionEn: 'The Pearl of the Adriatic, with powerful city walls and a famous Game of Thrones setting.', transportCode: 'DBV'
  },
  {
    id: 'zrh_01', city: 'Zurych', country: 'Szwajcaria', lat: 47.3769, lon: 8.5417, 
    coverImage: '', 
    shortDescription: 'Eleganckie miasto z widokiem na Alpy. Odkryj jezioro Zuryskie, luksusowe butiki i pyszną czekoladę.',
    shortDescriptionEn: 'An elegant city overlooking the Alps, Lake Zurich and excellent Swiss chocolate.', transportCode: 'ZRH'
  },
  {
    id: 'edi_01', city: 'Edynburg', country: 'Szkocja', lat: 55.9533, lon: -3.1883, 
    coverImage: '', 
    shortDescription: 'Tajemnicze, gotyckie miasto leżące na wygasłych wulkanach. Odkryj potężny zamek i szkocką whisky.',
    shortDescriptionEn: 'A mysterious Gothic city on extinct volcanoes, with a powerful castle and Scottish whisky.', transportCode: 'EDI'
  },
  {
    id: 'dub_01', city: 'Dublin', country: 'Irlandia', lat: 53.3498, lon: -6.2603, 
    coverImage: '', 
    shortDescription: 'Zielona stolica pełna celtyckiej historii i tętniących życiem pubów Temple Bar. Skosztuj idealnego Guinnessa.',
    shortDescriptionEn: 'A green capital full of Celtic history, lively pubs and the perfect Guinness.', transportCode: 'DUB'
  },
  {
    id: 'vlc_01', city: 'Walencja', country: 'Hiszpania', lat: 39.4699, lon: -0.3763, 
    coverImage: '', 
    shortDescription: 'Ojczyzna paelli. Zobacz futurystyczne Miasto Sztuki i Nauki i spędź popołudnie na piaszczystej plaży.',
    shortDescriptionEn: 'The home of paella, futuristic architecture and sandy Mediterranean beaches.', transportCode: 'VLC'
  },
  {
    id: 'nap_01', city: 'Neapol', country: 'Włochy', lat: 40.8518, lon: 14.2681, 
    coverImage: '', 
    shortDescription: 'Krzykliwy, autentyczny i pełen życia. Zjedz najlepszą pizzę na świecie w cieniu potężnego Wezuwiusza.',
    shortDescriptionEn: 'A lively and authentic city, home to world-famous pizza beneath Mount Vesuvius.', transportCode: 'NAP'
  },
  {
    id: 'opo_01', city: 'Porto', country: 'Portugalia', lat: 41.1579, lon: -8.6291, 
    coverImage: '', 
    shortDescription: 'Urokliwe miasto mostów i wina Porto. Zgub się w wąskich, kolorowych uliczkach dzielnicy Ribeira.',
    shortDescriptionEn: 'A charming city of bridges and port wine, with colourful Ribeira streets.', transportCode: 'OPO'
  },
  {
    id: 'ist_01', city: 'Stambuł', country: 'Turcja', lat: 41.0082, lon: 28.9784, 
    coverImage: '', 
    shortDescription: 'Gdzie Europa spotyka Azję. Zobacz majestatyczną Hagię Sofię i poczuj zapachy Grand Bazaaru.',
    shortDescriptionEn: 'Where Europe meets Asia, with Hagia Sophia and the aromas of the Grand Bazaar.', transportCode: 'IST'
  },
  {
    id: 'nce_01', city: 'Nicea', country: 'Francja', lat: 43.7102, lon: 7.2620, 
    coverImage: '', 
    shortDescription: 'Klejnot Lazurowego Wybrzeża. Przejdź się słynną Promenadą Anglików w pełnym słońcu Riwiery Francuskiej.',
    shortDescriptionEn: 'The jewel of the French Riviera, with the famous Promenade des Anglais.', transportCode: 'NCE'
  },
  {
    id: 'muc_01', city: 'Monachium', country: 'Niemcy', lat: 48.1351, lon: 11.5820, 
    coverImage: '', 
    shortDescription: 'Bawarska kultura, precle, piękne parki miejskie i bliskość alpejskich szczytów.',
    shortDescriptionEn: 'Bavarian culture, pretzels, beautiful parks and nearby Alpine peaks.', transportCode: 'MUC'
  },
  {
    id: 'mla_01', city: 'Valletta', country: 'Malta', lat: 35.8992, lon: 14.5141, 
    coverImage: '', 
    shortDescription: 'Stolica zakonów rycerskich zbudowana ze złocistego piaskowca. Prawdziwe muzeum pod gołym niebem.',
    shortDescriptionEn: 'A golden sandstone capital built by knights and shaped like an open-air museum.', transportCode: 'MLA'
  },
  {
    id: 'kef_01', city: 'Reykjavik', country: 'Islandia', lat: 64.1466, lon: -21.9426, 
    coverImage: '', 
    shortDescription: 'Kraina lodu i ognia. Idealna baza wypadowa do podziwiania zorzy polarnej, gejzerów i wodospadów.',
    shortDescriptionEn: 'A gateway to ice, fire, northern lights, geysers and spectacular waterfalls.', transportCode: 'KEF'
  },
  {
    id: 'gdn_01', city: 'Gdańsk', country: 'Polska', lat: 54.3520, lon: 18.6466, 
    coverImage: '', 
    shortDescription: 'Stolica bursztynu. Posmakuj morskiego klimatu spacerując malowniczą ulicą Długą, aż po słynnego Żurawia.',
    shortDescriptionEn: 'A Baltic city of amber, maritime atmosphere and the picturesque Long Street.', transportCode: 'GDN'
  },
  {
    id: 'wro_01', city: 'Wrocław', country: 'Polska', lat: 51.1079, lon: 17.0385, 
    coverImage: '', 
    shortDescription: 'Miasto setek mostów i krasnali. Tętniący życiem wrocławski rynek to jedno z najpiękniejszych miejsc w Polsce.',
    shortDescriptionEn: 'A city of hundreds of bridges and dwarfs, centred around a lively historic market square.', transportCode: 'WRO'
  },
  // --- OKAZJE LOTNICZE I POŁUDNIE EUROPY ---
  {
    id: 'bri_01', city: 'Bari', country: 'Włochy', lat: 41.1171, lon: 16.8719, 
    coverImage: '', 
    shortDescription: 'Słoneczna stolica Apulii nad Adriatykiem, słynąca ze średniowiecznego starego miasta Bari Vecchia i świeżych owoców morza.',
    shortDescriptionEn: 'A sun-drenched capital of Apulia with the charming Bari Vecchia old town and fresh seafood.', transportCode: 'BRI',
    isOffTheBeatenPath: true
  },
  {
    id: 'zad_01', city: 'Zadar', country: 'Chorwacja', lat: 44.1194, lon: 15.2314, 
    coverImage: '', 
    shortDescription: 'Niezwykłe Morskie Organy, rzymskie fora i zachwycające zachody słońca na wybrzeżu Dalmacji.',
    shortDescriptionEn: 'The Sea Organ, ancient Roman forum, and breathtaking sunsets on the Dalmatian coast.', transportCode: 'ZAD',
    isOffTheBeatenPath: true
  },
  {
    id: 'blq_01', city: 'Bolonia', country: 'Włochy', lat: 44.4949, lon: 11.3426, 
    coverImage: '', 
    shortDescription: 'Kulinarna stolica Włoch, słynąca z kilometrów zabytkowych arkad, uniwersyteckiej tradycji i wież Asinelli.',
    shortDescriptionEn: 'Italy\'s culinary capital, famed for endless porticoes, historic university and Asinelli towers.', transportCode: 'BLQ',
    isOffTheBeatenPath: true
  },

  // --- MNIEJ OCZYWISTE KIERUNKI I UKRYTE PEREŁKI (OFF THE BEATEN PATH) ---
  {
    id: 'aho_01', city: 'Alghero', country: 'Włochy', lat: 40.5579, lon: 8.3193,
    coverImage: '',
    shortDescription: 'Katalońska perła Sardynii otoczona murami obronnymi, z widokiem na szmaragdowe morze i klify Capo Caccia.',
    shortDescriptionEn: 'Sardinia\'s Catalan gem with ancient sea walls, emerald waters and Capo Caccia cliffs.',
    transportCode: 'AHO', isOffTheBeatenPath: true
  },
  {
    id: 'kotor_01', city: 'Kotor', country: 'Czarnogóra', lat: 42.4247, lon: 18.7712,
    coverImage: '',
    shortDescription: 'Zapierający dech w piersiach fiord południa (Boka Kotorska) ze średniowiecznymi murami pnącymi się po pionowych skałach.',
    shortDescriptionEn: 'Breathtaking southern fjord (Boka Kotorska) with medieval walls scaling dramatic limestone peaks.',
    transportCode: 'TIV', isOffTheBeatenPath: true
  },
  {
    id: 'lju_01', city: 'Lublana', country: 'Słowenia', lat: 46.0569, lon: 14.5058,
    coverImage: '',
    shortDescription: 'Jedna z najbardziej zielonych stolic Europy – zamek na wzgórzu, smoczy most i zaledwie 40 minut od bajkowego jeziora Bled.',
    shortDescriptionEn: 'One of Europe\'s greenest capitals – castle on a hill, Dragon Bridge and 40 min from Lake Bled.',
    transportCode: 'LJU', isOffTheBeatenPath: true
  },
  {
    id: 'bgo_01', city: 'Bergen', country: 'Norwegia', lat: 60.3913, lon: 5.3221,
    coverImage: '',
    shortDescription: 'Brama do norweskich fiordów. Drewniane domy Bryggen z listy UNESCO i spektakularna kolejka linowa na górę Fløyen.',
    shortDescriptionEn: 'The gateway to Norway\'s fjords, featuring the UNESCO-listed Bryggen wharf and Mount Fløyen funicular.',
    transportCode: 'BGO', isOffTheBeatenPath: true
  },
  {
    id: 'col_01', city: 'Colmar', country: 'Francja', lat: 48.0794, lon: 7.3585,
    coverImage: '',
    shortDescription: 'Bajkowa stolica alzackich win z kanałami Małej Wenecji i zachwycającymi domami z muru pruskiego.',
    shortDescriptionEn: 'A fairytale Alsatian wine capital with "Little Venice" canals and timber-framed houses.',
    transportCode: 'SXB', isOffTheBeatenPath: true
  },
  {
    id: 'sin_01', city: 'Sintra', country: 'Portugalia', lat: 38.8029, lon: -9.3817,
    coverImage: '',
    shortDescription: 'Mistyczna rezydencja królów ukryta w zielonych wzgórzach – baśniowy Pałac Pena i tajemnicza Quinta da Regaleira.',
    shortDescriptionEn: 'A mystical retreat of kings in lush misty hills, featuring fairytale Pena Palace and Quinta da Regaleira.',
    transportCode: 'LIS', isOffTheBeatenPath: true
  },
  {
    id: 'eas_01', city: 'San Sebastián', country: 'Hiszpania', lat: 43.3183, lon: -1.9812,
    coverImage: '',
    shortDescription: 'Światowa stolica smaku w Kraju Basków ze zjawiskową plażą La Concha i legendarną kulturą pintxos.',
    shortDescriptionEn: 'The world\'s gastronomic capital in the Basque Country, with La Concha beach and legendary pintxos.',
    transportCode: 'EAS', isOffTheBeatenPath: true
  },
  {
    id: 'tll_01', city: 'Tallinn', country: 'Estonia', lat: 59.4370, lon: 24.7536,
    coverImage: '',
    shortDescription: 'Najlepiej zachowane średniowieczne miasto północnej Europy, gdzie gotyckie baszty spotykają się z technologicznym duchem.',
    shortDescriptionEn: 'Northern Europe\'s best-preserved medieval city with cobblestone alleys and tech-forward energy.',
    transportCode: 'TLL', isOffTheBeatenPath: true
  },
  {
    id: 'mat_01', city: 'Matera', country: 'Włochy', lat: 40.6664, lon: 16.6043,
    coverImage: '',
    shortDescription: 'Unikatowe miasto w całości wykute w skałach wapiennych (Sassi) – jedno z najstarszych i najbardziej fascynujących miejsc globu.',
    shortDescriptionEn: 'A surreal UNESCO city carved entirely into limestone ravines (Sassi) – one of the oldest settlements on Earth.',
    transportCode: 'BRI', isOffTheBeatenPath: true
  },
  {
    id: 'tos_01', city: 'Tromsø', country: 'Norwegia', lat: 69.6492, lon: 18.9553,
    coverImage: '',
    shortDescription: 'Brama Arktyki za kołem podbiegunowym – zorza polarna, potężne fiordy i spektakularna Katedra Arktyczna.',
    shortDescriptionEn: 'The Arctic gateway beyond the polar circle – northern lights, dramatic fjords and the Arctic Cathedral.',
    transportCode: 'TOS', isOffTheBeatenPath: true
  },
  {
    id: 'ohd_01', city: 'Ochryda', country: 'Macedonia Północna', lat: 41.1172, lon: 20.8016,
    coverImage: '',
    shortDescription: 'Starożytne jezioro z krystaliczną wodą i ikoniczną cerkwią św. Jana zawieszoną na urwisku skalnym nad taflą wody.',
    shortDescriptionEn: 'An ancient crystal-clear lake with iconic cliffside Saint John at Kaneo monastery.',
    transportCode: 'OHD', isOffTheBeatenPath: true
  },
  {
    id: 'gro_01', city: 'Girona', country: 'Hiszpania', lat: 41.9794, lon: 2.8214,
    coverImage: '',
    shortDescription: 'Kataloński klejnot z kolorowymi kamienicami nad rzeką Onyar, monumentalną katedrą i zabytkową dzielnicą żydowską.',
    shortDescriptionEn: 'A Catalan medieval treasure with colourful Onyar river houses and Jewish Quarter labyrinth.',
    transportCode: 'GRO', isOffTheBeatenPath: true
  },
  {
    id: 'hal_01', city: 'Hallstatt', country: 'Austria', lat: 47.5622, lon: 13.6493,
    coverImage: '',
    shortDescription: 'Malownicza alpejska wioska przeglądająca się w tafli jeziora, z najstarszą kopalnią soli i drewnianą architekturą.',
    shortDescriptionEn: 'A postcard-perfect Alpine village mirrored in glassy lake waters, home to the world\'s oldest salt mine.',
    transportCode: 'SZG', isOffTheBeatenPath: true
  },
  {
    id: 'brq_01', city: 'Brno', country: 'Czechy', lat: 49.1951, lon: 16.6068,
    coverImage: '',
    shortDescription: 'Klimatyczna stolica Moraw z modernistyczną Willą Tugendhat (UNESCO), podziemnym labiryntem i lokalnymi winiarniami.',
    shortDescriptionEn: 'Moravia\'s creative capital with UNESCO Villa Tugendhat, underground cellars and local vineyards.',
    transportCode: 'BRQ', isOffTheBeatenPath: true
  },
  {
    id: 'snd_01', city: 'Sandomierz', country: 'Polska', lat: 50.6800, lon: 21.7500,
    coverImage: '',
    shortDescription: 'Mały Rzym na siedmiu lessowych wzgórzach z renesansowym rynkiem, tajemniczymi podziemiami i Wąwozem Królowej Jadwigi.',
    shortDescriptionEn: 'A picturesque historic town perched over the Vistula on seven loess hills with royal heritage.',
    transportCode: 'Sandomierz', isOffTheBeatenPath: true
  },
  {
    id: 'szc_01', city: 'Szczawnica', country: 'Polska', lat: 49.4278, lon: 20.4856,
    coverImage: '',
    shortDescription: 'Klimatyczne uzdrowisko w sercu Pienin – spływ Przełomem Dunajca, widok na Trzy Korony i pijalnie wód mineralnych.',
    shortDescriptionEn: 'A tranquil mountain spa resort nestled in the Pieniny mountains along the Dunajec Gorge.',
    transportCode: 'Szczawnica'
  },
  {
    id: 'zak_01', city: 'Zakopane', country: 'Polska', lat: 49.2992, lon: 19.9496,
    coverImage: '',
    shortDescription: 'Zimowa i letnia stolica Tatr. Wyrusz na szlaki Morskiego Oka, Kasprowego Wierchu i poczuj góralski klimat Krupówek.',
    shortDescriptionEn: 'The winter and summer capital of the Polish Tatras with breathtaking mountain trails and highland culture.',
    transportCode: 'Zakopane'
  },
  {
    id: 'tor_01', city: 'Toruń', country: 'Polska', lat: 53.0138, lon: 18.5984,
    coverImage: '',
    shortDescription: 'Gotycka perła UNESCO nad Wisłą. Miasto Mikołaja Kopernika, pachnące tradycyjnymi toruńskimi piernikami.',
    shortDescriptionEn: 'A UNESCO-listed gothic jewel on the Vistula, birthplace of Copernicus and fragrant traditional gingerbread.',
    transportCode: 'Toruń Główny'
  },
  {
    id: 'poz_01', city: 'Poznań', country: 'Polska', lat: 52.4064, lon: 16.9252,
    coverImage: '',
    shortDescription: 'Kolorowy Stary Rynek ze słynnymi koziołkami, kolebka polskiej państwowości na Ostrowie Tumskim i rogaliki świętomarcińskie.',
    shortDescriptionEn: 'A vibrant old town square with historic mechanical goats, birthplace of Poland at Ostrów Tumski and St. Martin croissants.',
    transportCode: 'POZ'
  },
  {
    id: 'szg_01', city: 'Salzburg', country: 'Austria', lat: 47.8095, lon: 13.0550,
    coverImage: '',
    shortDescription: 'Barokowe miasto Mozarta u podnóża Alp, z majestatyczną twierdzą Hohensalzburg i ogrodami pałacu Mirabell.',
    shortDescriptionEn: 'Mozart\'s baroque hometown framed by the Alps, boasting Hohensalzburg fortress and enchanting Mirabell gardens.',
    transportCode: 'SZG'
  },
  {
    id: 'pmo_01', city: 'Palermo', country: 'Włochy', lat: 38.1157, lon: 13.3615,
    coverImage: '',
    shortDescription: 'Fascynująca stolica Sycylii z bizantyjsko-arabską architekturą, gwarnymi targami i widokiem na Zatokę Palermo.',
    shortDescriptionEn: 'Sicily\'s captivating capital of Norman-Arab palaces, vibrant bustling markets and world-class street food.',
    transportCode: 'PMO'
  },
  {
    id: 'svq_01', city: 'Sewilla', country: 'Hiszpania', lat: 37.3891, lon: -5.9845,
    coverImage: '',
    shortDescription: 'Gorąca stolica Andaluzji. Zachwycający plac Plaza de España, pałac Alcázar i ojczyzna pasjonującego flamenco.',
    shortDescriptionEn: 'The passionate heart of Andalusia, home to fairy-tale Plaza de España, the Alcázar palace and authentic flamenco.',
    transportCode: 'SVQ'
  },

  // --- JEDNODNIOWE WYPADY BEZ NOCLEGU W OKOLICY (SAMOCHÓD) ---
  {
    id: 'kaz_01', city: 'Kazimierz Dolny', country: 'Polska', lat: 51.3235, lon: 21.9547,
    coverImage: '',
    shortDescription: 'Klimatyczne miasteczko artystów nad Wisłą – słynny rynek, Wąwóz Korzeniowy Dół, Góra Trzech Krzyży i pyszne koguty maślane.',
    shortDescriptionEn: 'An artistic historic town by the Vistula with a charming renaissance square, Root Loess Gorge and Three Crosses Hill.',
    transportCode: 'Kazimierz Dolny',
    isDayTrip: true
  },
  {
    id: 'zel_01', city: 'Żelazowa Wola', country: 'Polska', lat: 52.2570, lon: 20.3160,
    coverImage: '',
    shortDescription: 'Zielony wypad pod Warszawę: zabytkowy dworek i park Fryderyka Chopina oraz dziewicze ścieżki Kampinoskiego Parku Narodowego.',
    shortDescriptionEn: 'A peaceful green getaway near Warsaw: birthplace and manor park of Frédéric Chopin and wilderness trails of Kampinos National Park.',
    transportCode: 'Żelazowa Wola',
    isDayTrip: true
  },
  {
    id: 'plo_01', city: 'Płock', country: 'Polska', lat: 52.5463, lon: 19.7065,
    coverImage: '',
    shortDescription: 'Historyczna stolica Mazowsza ze spektakularnym Wzgórzem Tumskim nad szeroką Wisłą, nowoczesnym molo i zabytkowym rynkiem.',
    shortDescriptionEn: 'Historic capital of Mazovia with dramatic views from Tumskie Hill over the Vistula, modern pier and historic market.',
    transportCode: 'Płock',
    isDayTrip: true
  },
  {
    id: 'ojc_01', city: 'Ojcowski Park Narodowy', country: 'Polska', lat: 50.2114, lon: 19.8294,
    coverImage: '',
    shortDescription: 'Królewski jednodniowy spacer wśród białych ostańców wapiennych Jury – Zamek Pieskowa Skała, Maczuga Herkulesa i Grota Łokietka.',
    shortDescriptionEn: 'Spectacular limestone towers, Pieskowa Skała Castle, Hercules’ Club and Łokietek Cave in Poland’s smallest national park.',
    transportCode: 'Ojców',
    isDayTrip: true
  },
  {
    id: 'mal_01', city: 'Zamek w Malborku', country: 'Polska', lat: 54.0398, lon: 19.0280,
    coverImage: '',
    shortDescription: 'Najpotężniejsza ceglana twierdza rycerska na świecie (UNESCO). Fascynujący jednodniowy wypad na zwiedzanie zamkowych komnat nad Nogatem.',
    shortDescriptionEn: 'The world’s largest brick gothic fortress (UNESCO). A majestic day trip exploring grand Teutonic halls by the Nogat River.',
    transportCode: 'Malbork',
    isDayTrip: true
  },
  {
    id: 'ogr_01', city: 'Zamek Ogrodzieniec', country: 'Polska', lat: 50.4533, lon: 19.5517,
    coverImage: '',
    shortDescription: 'Najbardziej imponujące orle gniazdo Jury Krakowsko-Częstochowskiej. Malownicze ruiny wkomponowane w monumentalne skały Podzamcza.',
    shortDescriptionEn: 'The most imposing castle ruins on the Eagle Nests Trail, nestled in dramatic Jurassic limestone crags.',
    transportCode: 'Podzamcze',
    isDayTrip: true
  },
  {
    id: 'lod_01', city: 'Łódź', country: 'Polska', lat: 51.7592, lon: 19.4560,
    coverImage: '',
    shortDescription: 'Tętniący życiem dzień w sercu Polski: spacer reprezentacyjną Piotrkowską, zrewitalizowana Manufaktura i magiczny klimat Księżego Młyna.',
    shortDescriptionEn: 'A vibrant day trip discovering iconic Piotrkowska street, revitalized Manufaktura factory complex and atmospheric Księży Młyn.',
    transportCode: 'Łódź Fabryczna',
    isDayTrip: true
  }
];

// ETAP 3: Baza destynacji posiadających gotowy, opracowany szablon wycieczki
export const CITIES_WITH_PREDEFINED_PLANS = new Set([
  // Główne europejskie city-breaki
  'Rzym',
  'Barcelona',
  'Paryż',
  'Londyn',
  'Ateny',
  'Kraków',
  'Praga',
  'Wiedeń',
  'Budapeszt',
  'Berlin',
  'Mediolan',
  'Gdańsk',
  'Wrocław',
  'Lizbona',
  'Madryt',
  'Amsterdam',
  'Kopenhaga',
  'Wenecja',
  'Dubrownik',
  'Zurych',
  'Edynburg',
  'Dublin',
  'Walencja',
  'Neapol',
  'Porto',
  'Stambuł',
  'Nicea',
  'Monachium',
  'Valletta',
  'Reykjavik',
  // Polskie i regionalne wyjazdy z gotowym planem
  'Toruń',
  'Poznań',
  'Zakopane',
  'Sandomierz',
  'Szczawnica',
  'Salzburg',
  'Bolonia',
  'Sewilla',
  'Palermo',
  'Brno',
  'Hallstatt',
  'Girona',
  'Colmar',
  'Sintra',
  // Jednodniowe wypady bez noclegu autem
  'Kazimierz Dolny',
  'Żelazowa Wola',
  'Płock',
  'Ojcowski Park Narodowy',
  'Zamek w Malborku',
  'Zamek Ogrodzieniec',
  'Łódź',
]);

// Baza rozbudowanych, ikonicznych atrakcji (8-12 na miasto, 4-5 na jednodniowe wypady)
export const DEFAULT_ATTRACTIONS_BY_CITY: Record<string, string[]> = {
  Rzym: ['Koloseum i Forum Romanum', 'Watykan i Bazylika św. Piotra', 'Muzea Watykańskie', 'Fontanna di Trevi i Panteon', 'Plac Hiszpański', 'Zatybrze (Trastevere)', 'Plac Navona', 'Zamek Świętego Anioła', 'Villa Borghese'],
  Barcelona: ['Sagrada Família', 'Park Güell', 'Dzielnica Gotycka (Barri Gòtic)', 'Katedra w Barcelonie', 'Casa Batlló', 'Casa Milà (La Pedrera)', 'Wzgórze Montjuïc', 'Plaża Barceloneta', 'Targ La Boqueria', 'Park Ciutadella'],
  Paryż: ['Wieża Eiffla', 'Muzeum Luwr', 'Katedra Notre-Dame', 'Montmartre i Sacré-Cœur', 'Ogrody Tuileries', 'Pola Elizejskie i Łuk Triumfalny', 'Sainte-Chapelle', 'Dzielnica Łacińska', 'Rejs po Sekwanie'],
  Londyn: ['Big Ben i Pałac Westminsterski', 'British Museum', 'Tower Bridge i Tower of London', 'London Eye', 'Pałac Buckingham', 'Opactwo Westminsterskie', 'Covent Garden', 'Hyde Park', 'Targ Borough Market'],
  Ateny: ['Akropol i Partenon', 'Muzeum Akropolu', 'Dzielnica Plaka', 'Świątynia Zeusa Olimpijskiego', 'Agora Ateńska', 'Wzgórze Likawitos', 'Ogród Narodowy', 'Plac Syntagma'],
  Kraków: ['Rynek Główny i Sukiennice', 'Bazylika Mariacka', 'Zamek Królewski na Wawelu', 'Katedra Wawelska', 'Kazimierz (Dzielnica Żydowska)', 'Planty Krakowskie', 'Kopiec Kościuszki', 'Kładka Ojca Bernatka', 'Muzeum Czartoryskich'],
  Praga: ['Most Karola', 'Zamek na Hradczanach', 'Katedra św. Wita', 'Rynek Staromiejski i Zegar Astronomiczny', 'Złota Uliczka', 'Dzielnica Malá Strana', 'Wzgórze Petřín', 'Wyszehrad', 'Tańczący Dom'],
  Wiedeń: ['Pałac Schönbrunn i ogrody', 'Katedra św. Szczepana', 'Pałac Hofburg', 'Pałac Belweder', 'Opera Wiedeńska', 'Dzielnica Muzeów MuseumsQuartier', 'Ulica Graben', 'Prater i Diabelski Młyn'],
  Budapeszt: ['Parlament w Budapeszcie', 'Baszta Rybacka', 'Kościół Macieja', 'Zamek w Budzie', 'Termy Széchenyi', 'Most Łańcuchowy', 'Bazylika św. Stefana', 'Wielka Hala Targowa', 'Wzgórze Gellerta'],
  Berlin: ['Brama Brandenburska', 'Wyspa Muzeów', 'Reichstag i szklana kopuła', 'East Side Gallery', 'Checkpoint Charlie', 'Katedra Berlińska', 'Alexanderplatz i wieża telewizyjna', 'Pałac Charlottenburg'],
  Gdańsk: ['Długi Targ i Fontanna Neptuna', 'Żuraw nad Motławą', 'Bazylika Mariacka', 'Ulica Mariacka', 'Europejskie Centrum Solidarności', 'Muzeum II Wojny Światowej', 'Park Oliwski i Katedra w Oliwie', 'Molo w Brzeźnie'],
  Wrocław: ['Rynek i Gotycki Ratusz', 'Ostrów Tumski i Katedra', 'Panorama Racławicka', 'Szlak Wrocławskich Krasnali', 'Wyspa Słodowa', 'Hala Stulecia i Pawilon Czterech Kopuł', 'Ogród Japoński', 'Most Tumski'],
  Lizbona: ['Klasztor Hieronimitów', 'Wieża Belém', 'Dzielnica Alfama', 'Zamek św. Jerzego', 'Punkt widokowy Miradouro da Senhora do Monte', 'Winda Santa Justa', 'Plac Praça do Comércio', 'Dzielnica Bairro Alto', 'Tramwaj 28'],
  Madryt: ['Muzeum Prado', 'Pałac Królewski w Madrycie', 'Park El Retiro i Pałac Kryształowy', 'Plaza Mayor', 'Plac Puerta del Sol', 'Ulica Gran Vía', 'Świątynia Debod', 'Muzeum Królowej Zofii'],
  Amsterdam: ['Rijksmuseum', 'Muzeum Van Gogha', 'Kanały Prinsengracht i Keizersgracht', 'Dom Anny Frank', 'Dzielnica Jordaan', 'Plac Dam i Pałac Królewski', 'Targ Kwiatowy Bloemenmarkt', 'Vondelpark'],
  Kopenhaga: ['Port Nyhavn', 'Ogrody Tivoli', 'Pałac Amalienborg i zmiana warty', 'Syrenka Kopenhaska', 'Zamek Rosenborg', 'Okrągła Wieża Rundetårn', 'Pałac Christiansborg', 'Ulica Strøget'],
  Mediolan: ['Katedra Duomo i taras widokowy', 'Galleria Vittorio Emanuele II', 'Zamek Sforzów', 'Park Sempione', 'Kościół Santa Maria delle Grazie', 'Dzielnica Navigli i kanały', 'Dzielnica Brera i Pinakoteka', 'Teatr La Scala'],
  Wenecja: ['Plac i Bazylika św. Marka', 'Most Rialto i targ', 'Pałac Dożów', 'Most Westchnień', 'Canale Grande', 'Bazylika Santa Maria della Salute', 'Wyspa Burano', 'Wyspa Murano'],
  Dubrownik: ['Średniowieczne mury obronne', 'Ulica Stradun', 'Fort Lovrijenac', 'Wzgórze Srđ i kolejka linowa', 'Brama Pile', 'Pałac Rektorów', 'Stary Port miejski', 'Wyspa Lokrum'],
  Zurych: ['Jezioro Zuryskie i promenada', 'Stare Miasto Altstadt', 'Kościół Grossmünster', 'Kościół Fraumünster', 'Ulica Bahnhofstrasse', 'Wzgórze Lindenhof', 'Szwajcarskie Muzeum Narodowe', 'Wzgórze Uetliberg'],
  Edynburg: ['Zamek w Edynburgu', 'Trakt Royal Mile', 'Wzgórze Calton Hill', 'Wygasły wulkan Arthur\'s Seat', 'Pałac Holyroodhouse', 'Zaułek Victoria Street', 'Katedra św. Idziego', 'Dean Village'],
  Dublin: ['Kolegium Trójcy Świętej (Book of Kells)', 'Dzielnica Temple Bar', 'Katedra św. Patryka', 'Browar Guinness Storehouse', 'Katedra Christ Church', 'Zamek Dubliński', 'Most Ha\'penny Bridge', 'Park St Stephen\'s Green'],
  Walencja: ['Miasto Sztuki i Nauki', 'Ogrody Turia', 'Katedra w Walencji i wieża Miguelete', 'Targ Mercado Central', 'Plaża Malvarrosa', 'Giełda Jedwabiu Lonja de la Seda', 'Zabytkowe bramy Torres de Serranos', 'Dzielnica El Carmen'],
  Neapol: ['Spaccanapoli', 'Zamek Castel dell\'Ovo', 'Podziemny Neapol (Napoli Sotterranea)', 'Katedra w Neapolu', 'Plac Piazza del Plebiscito', 'Zamek Castel Sant\'Elmo', 'Klasztor Santa Chiara', 'Galeria Umberto I'],
  Porto: ['Dzielnica Ribeira nad rzeką Douro', 'Most Ponte Dom Luís I', 'Księgarnia Livraria Lello', 'Katedra Sé do Porto', 'Wieża i Kościół Clérigos', 'Dworzec São Bento', 'Vila Nova de Gaia i piwnice wina Porto', 'Ogrody Pałacu Kryształowego'],
  Stambuł: ['Hagia Sophia', 'Błękitny Meczet', 'Pałac Topkapi', 'Wielki Bazar (Kapalıçarşı)', 'Cysterna Bazyliki', 'Wieża Galata', 'Bazar Przypraw', 'Ulica Istiklal', 'Rejs statkiem po Bosforze'],
  Nicea: ['Promenada Anglików', 'Wzgórze Zamkowe (Colline du Château)', 'Stare Miasto Vieux Nice', 'Targ kwiatowy Cours Saleya', 'Plac Masséna', 'Katedra św. Reparaty', 'Muzeum Marca Chagalla', 'Przystań Port Lympia'],
  Monachium: ['Plac Marienplatz i Nowy Ratusz', 'Ogród Angielski (Englischer Garten)', 'Pałac Nymphenburg', 'Kościół Frauenkirche', 'Rezydencja w Monachium (Residenz)', 'Targ Viktualienmarkt', 'Muzeum BMW i Park Olimpijski', 'Plac Odeonsplatz'],
  Valletta: ['Konkatedra św. Jana', 'Górne Ogrody Barrakka', 'Fort św. Elma', 'Pałac Wielkich Mistrzów', 'Ulica Republic Street', 'Dolne Ogrody Barrakka', 'Teatr Manoel', 'Rejs łodzią dgħajsa do Trzech Miast'],
  Reykjavik: ['Kościół Hallgrímskirkja', 'Błękitna Laguna (Blue Lagoon)', 'Koncertowa Harpa', 'Trasa Złotego Kręgu (Gullfoss i Geysir)', 'Park Narodowy Thingvellir', 'Ulica Laugavegur', 'Rzeźba Solfar', 'Stary Port'],
  Alghero: ['Stare Miasto z katalońskimi murami', 'Klify Capo Caccia', 'Grota Neptuna', 'Plaża Spiaggia delle Bombarde', 'Katedra Niepokalanego Poczęcia NMP', 'Plaża Spiaggia di Maria Pia', 'Nurag Palmavera', 'Promenada Lungomare Dante'],
  Kotor: ['Starówka w Kotorze i Katedra św. Tryfona', 'Mury twierdzy San Giovanni', 'Wyspa Matki Boskiej na Skale', 'Zatoka Boka Kotorska', 'Brama Morska i Plac Broni', 'Cerkiew św. Mikołaja', 'Miasteczko Perast', 'Błękitna Grota'],
  Lublana: ['Zamek w Lublanie (Ljubljanski grad)', 'Potrójny Most i Smoczy Most', 'Park Tivoli', 'Wypad nad Jezioro Bled', 'Plac Prešerena', 'Centralny Targ w Lublanie', 'Katedra św. Mikołaja', 'Rejs statkiem po Lublanicy'],
  Bergen: ['Zabytkowa dzielnica Bryggen (UNESCO)', 'Wjazd kolejką linową na górę Fløyen', 'Targ Rybny Fisketorget', 'Fiord Hardangerfjord', 'Twierdza Bergenhus', 'Szczyt Ulriken', 'Muzeum Sztuki KODE', 'Kościół św. Marii'],
  Colmar: ['Dzielnica Mała Wenecja (La Petite Venise)', 'Zabytkowy dom Maison des Têtes', 'Muzeum Unterlinden', 'Winiarski Szlak Alzacji', 'Dom Pfistera', 'Kościół św. Marcina', 'Dzielnica Garbarzy', 'Miasteczko Riquewihr'],
  Sintra: ['Baśniowy Pałac Pena', 'Posiadłość Quinta da Regaleira', 'Zamek Maurów', 'Przylądek Cabo da Roca', 'Narodowy Pałac w Sintra', 'Pałac Monserrate', 'Krzyż Cruz Alta', 'Ogrody Pena'],
  'San Sebastián': ['Plaża La Concha', 'Stare Miasto Parte Vieja (bary pintxos)', 'Wzgórze Monte Urgull', 'Pałac Miramar', 'Bazylika Santa María del Coro', 'Rzeźba Grzebień Wiatru', 'Plaża Zurriola', 'Wzgórze Monte Igueldo'],
  Tallinn: ['Średniowieczny Rynek Raekoja plats', 'Wzgórze Toompea i Zamek', 'Baszta Gruba Małgorzata', 'Kreatywna dzielnica Telliskivi', 'Sobór św. Aleksandra Newskiego', 'Kościół św. Olafa', 'Platforma widokowa Kohtuotsa', 'Pałac Kadriorg'],
  Matera: ['Dzielnica Sasso Barisano', 'Dzielnica Sasso Caveoso', 'Katedra w Materze', 'Kościoły rupestralne w skałach', 'Park Murgia Materana', 'Podziemny zbiornik Palombaro Lungo', 'Dom jaskiniowy Casa Grotta', 'Muzeum MUSMA'],
  Tromsø: ['Katedra Arktyczna', 'Kolejka Fjellheisen z panoramą fiordu', 'Muzeum Polarne', 'Wyprawa na zorzę polarną', 'Centrum Polaria', 'Port w Tromsø', 'Drewniany kościół Domkirke', 'Rejs po fiordach'],
  Ochryda: ['Cerkiew św. Jana w Kaneo nad jeziorem', 'Twierdza Samuela', 'Starożytny teatr w Ochrydzie', 'Klasztor św. Nauma', 'Cerkiew św. Zofii', 'Plaoshnik', 'Promenada nad jeziorem', 'Zatoka Kości'],
  Girona: ['Katedra w Gironie i monumentalne schody', 'Kolorowe domy nad rzeką Onyar', 'Dzielnica żydowska El Call', 'Średniowieczne mury miejskie', 'Most Eiffla', 'Łaźnie arabskie', 'Klasztor Sant Pere de Galligants', 'Plac Plaça de la Independència'],
  Hallstatt: ['Punkt widokowy nad jeziorem Hallstatt', 'Kopalnia soli Salzwelten', 'Kostnica Beinhaus', 'Platforma widokowa Skywalk', 'Rynek miejski Marktplatz', 'Kościół ewangelicki', 'Rejs łodzią po jeziorze', 'Wodospad Waldbachstrub'],
  Brno: ['Modernistyczna Willa Tugendhat (UNESCO)', 'Zamek Špilberk', 'Katedra św. Piotra i Pawła', 'Labirynt podziemny pod Targiem Warzywnym', 'Stary Ratusz ze smokiem brneńskim', 'Plac Wolności', 'Willa Löw-Beer', 'Zamek Veveří'],
  Sandomierz: ['Rynek i renesansowy Ratusz', 'Podziemna Trasa Turystyczna', 'Wąwóz Królowej Jadwigi', 'Brama Opatowska', 'Zamek Królewski w Sandomierzu', 'Bazylika Katedralna', 'Ucho Igielne', 'Góry Pieprzowe'],
  Szczawnica: ['Spływ Przełomem Dunajca', 'Wjazd kolejką na Palenicę', 'Pijalnia wód mineralnych', 'Wąwóz Homole i Pieniny', 'Rezerwat Biała Woda', 'Promenada nad Grajcarkiem', 'Schronisko pod Bereśnikiem', 'Trzy Korony'],
  Zadar: ['Morskie Organy', 'Instalacja Pozdrowienie Słońca', 'Rzymskie Forum i Kościół św. Donata', 'Katedra św. Anastazji', 'Brama Lądowa', 'Plac Pięciu Studni', 'Park Królowej Jeleny', 'Plaża Kolovare'],
  Bolonia: ['Piazza Maggiore i Bazylika św. Petroniusza', 'Dwie Krzywe Wieże (Due Torri)', 'Słynne bolońskie arkady (portyki)', 'Dzielnica uniwersytecka i Archiginnasio', 'Fontanna Neptuna', 'Sanktuarium Madonna di San Luca', 'Targ Quadrilatero', 'Bazylika Santo Stefano'],
  Zakopane: ['Dolina Kościeliska i Jaskinia Mroźna', 'Morskie Oko i Czarny Staw', 'Wjazd kolejką na Kasprowy Wierch', 'Krupówki i Muzeum Tatrzańskie', 'Gubałówka', 'Wielka Krokiew', 'Hala Gąsienicowa', 'Dolina Chochołowska'],
  Toruń: ['Ratusz Staromiejski i Rynek', 'Żywe Muzeum Piernika', 'Dom Mikołaja Kopernika', 'Krzywa Wieża w Toruniu', 'Katedra św. Janów', 'Ruiny Zamku Krzyżackiego', 'Bulwar Filadelfijski', 'Planetarium w Toruniu'],
  Poznań: ['Stary Rynek i poznańskie koziołki', 'Ostrów Tumski i Brama Poznania', 'Park Cytadela', 'Jezioro Maltańskie', 'Katedra Poznańska', 'Palmiarnia Poznańska', 'Fara Poznańska', 'Stary Browar'],
  Salzburg: ['Twierdza Hohensalzburg', 'Ogrody Pałacu Mirabell', 'Ulica Getreidegasse (Dom Mozarta)', 'Katedra w Salzburgu', 'Pałac Hellbrunn z fontannami', 'Wzgórze Kapuzinerberg', 'Muzeum DomQuartier', 'Kolejka Festungsbahn'],
  Palermo: ['Katedra w Palermo', 'Pałac Normanów i Cappella Palatina', 'Targ Ballarò', 'Teatro Massimo', 'Quattro Canti', 'Fontanna Pretoria', 'Katakumby Kapucynów', 'Plaża Mondello'],
  Sewilla: ['Plaza de España i Park Marii Luizy', 'Katedra w Sewilli i wieża Giralda', 'Pałac Królewski Real Alcázar', 'Dzielnica Santa Cruz', 'Metropol Parasol (Las Setas)', 'Złota Wieża (Torre del Oro)', 'Dzielnica Triana', 'Pałac Casa de Pilatos'],
  'Kazimierz Dolny': ['Rynek i renesansowe kamienice Przybyłów', 'Wąwóz Korzeniowy Dół', 'Góra Trzech Krzyży', 'Ruiny Zamku Kazimierzowskiego i Baszta', 'Bulwar Nadwiślański'],
  'Żelazowa Wola': ['Dworek Chopina i park krajobrazowy', 'Kampinoski Park Narodowy - Szlak Puszczański', 'Ośrodek Edukacyjny w Granicy', 'Zabytkowy kościół obronny w Brochowie'],
  'Płock': ['Wzgórze Tumskie i panorama Wisły', 'Molo w Płocku', 'Bazylika Katedralna Wniebowzięcia NMP', 'Stary Rynek i Ratusz', 'Zabytkowa Rogatka Warszawska'],
  'Ojcowski Park Narodowy': ['Zamek Pieskowa Skała i Maczuga Herkulesa', 'Dolina Prądnika i Brama Krakowska', 'Grota Łokietka', 'Ruiny Zamku w Ojcowie', 'Jaskinia Ciemna'],
  'Zamek w Malborku': ['Zamek Średni i Pałac Wielkich Mistrzów', 'Zamek Wysoki i Kościół NMP', 'Taras widokowy nad Nogatem i Wały Plauena', 'Zamek Niski i Przedzamcze'],
  'Zamek Ogrodzieniec': ['Ruiny Zamku Ogrodzieniec', 'Gród na Górze Birów', 'Skalne ostańce Jury Krakowsko-Częstochowskiej', 'Park Doświadczeń Fizycznych'],
  'Łódź': ['Ulica Piotrkowska i Pasaż Róży', 'Centrum Manufaktura i Muzeum Fabryki', 'Zabytkowe osiedle fabryczne Księży Młyn', 'Kompleks EC1 Łódź - Miasto Kultury', 'Biała Fabryka'],
};

// ETAP 1: Polskie lotniska wylotowe
export interface AirportInfo {
  code: string;
  city: string;
  lat: number;
  lon: number;
}

export const POLISH_AIRPORTS: AirportInfo[] = [
  { code: 'WAW', city: 'Warszawa', lat: 52.1672, lon: 20.9679 },
  { code: 'KRK', city: 'Kraków', lat: 50.0777, lon: 19.7848 },
  { code: 'GDN', city: 'Gdańsk', lat: 54.3776, lon: 18.4662 },
  { code: 'WRO', city: 'Wrocław', lat: 51.1027, lon: 16.8858 },
  { code: 'KTW', city: 'Katowice', lat: 50.4743, lon: 19.0800 },
  { code: 'POZ', city: 'Poznań', lat: 52.4210, lon: 16.8260 },
];

export function findNearestAirport(lat: number, lon: number): AirportInfo {
  let best = POLISH_AIRPORTS[0];
  let minD = Infinity;
  for (const ap of POLISH_AIRPORTS) {
    const d = calculateDistanceKm(lat, lon, ap.lat, ap.lon);
    if (d < minD) {
      minD = d;
      best = ap;
    }
  }
  return best;
}

async function fetchWithTimeout(url: string, ms = 3500): Promise<Response> {
  const controller = new AbortController();
  const id = setTimeout(() => controller.abort(), ms);
  try {
    return await fetch(url, { signal: controller.signal });
  } finally {
    clearTimeout(id);
  }
}

// Zdjęcie lokalizacji wyłącznie z Google Places (z pamięcią w placesPhotoService).
// Brak zdjęcia = null, a karta pokazuje placeholder.
export async function fetchCityGooglePhoto(
  city: string,
  _lat?: number,
  _lon?: number,
  country?: string
): Promise<string | null> {
  try {
    return await fetchGoogleCityPhoto(city, country || '');
  } catch (e) {
    console.warn(`[Google Places City Photo] Błąd dla ${city}:`, e);
    return null;
  }
}

export function determineTransport(distanceKm: number): 'flight' | 'train' | 'car' {
  if (distanceKm < 120) return 'car';
  if (distanceKm <= 550) return 'train';
  return 'flight';
}

export function calculateDistanceKm(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const R = 6371;
  const dLat = ((lat2 - lat1) * Math.PI) / 180;
  const dLon = ((lon2 - lon1) * Math.PI) / 180;
  const a = Math.sin(dLat / 2) ** 2 + Math.cos((lat1 * Math.PI) / 180) * Math.cos((lat2 * Math.PI) / 180) * Math.sin(dLon / 2) ** 2;
  return Math.round(R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a)));
}

/**
 * Rozwiązuje prawidłowy 3-literowy kod IATA lotniska docelowego dla zapytań Skyscanner / wyszukiwarek lotów.
 * Chroni przed generowaniem błędnych URL-i (np. ze spacjami lub nazwami stacji kolejowych jak 'Kraków Główny').
 */
export function resolveAirportIataCode(transportCode?: string, city?: string): string {
  if (transportCode && /^[A-Za-z]{3}$/.test(transportCode.trim())) {
    return transportCode.trim().toUpperCase();
  }

  const lookup = `${city || ''} ${transportCode || ''}`.toLowerCase().trim();

  const MAPPING: Record<string, string> = {
    'kraków': 'KRK',
    'krakow': 'KRK',
    'warszawa': 'WAW',
    'warsaw': 'WAW',
    'gdańsk': 'GDN',
    'gdansk': 'GDN',
    'wrocław': 'WRO',
    'wroclaw': 'WRO',
    'poznań': 'POZ',
    'poznan': 'POZ',
    'katowice': 'KTW',
    'łódź': 'LCJ',
    'lodz': 'LCJ',
    'zakopane': 'KRK',
    'toruń': 'BZG',
    'torun': 'BZG',
    'bydgoszcz': 'BZG',
    'rzeszów': 'RZE',
    'rzeszow': 'RZE',
    'lublin': 'LUW',
    'szczecin': 'SZZ',
    'sandomierz': 'RZE',
    'szczawnica': 'KRK',
    'malbork': 'GDN',
    'ojców': 'KRK',
    'podzamcze': 'KTW',
    'płock': 'WMI',
    'plock': 'WMI',
    'żelazowa wola': 'WAW',
    'kazimierz dolny': 'LUW',
    'rzym': 'ROM',
    'rome': 'ROM',
    'paryż': 'PAR',
    'paris': 'PAR',
    'londyn': 'LON',
    'london': 'LON',
    'barcelona': 'BCN',
    'ateny': 'ATH',
    'athens': 'ATH',
    'praga': 'PRG',
    'prague': 'PRG',
    'wiedeń': 'VIE',
    'vienna': 'VIE',
    'budapeszt': 'BUD',
    'budapest': 'BUD',
    'berlin': 'BER',
    'lizbona': 'LIS',
    'lisbon': 'LIS',
    'madryt': 'MAD',
    'madrid': 'MAD',
    'amsterdam': 'AMS',
    'kopenhaga': 'CPH',
    'copenhagen': 'CPH',
    'mediolan': 'MXP',
    'milan': 'MXP',
    'wenecja': 'VCE',
    'venice': 'VCE',
    'dubrownik': 'DBV',
    'dubrovnik': 'DBV',
    'zurych': 'ZRH',
    'zurich': 'ZRH',
    'edynburg': 'EDI',
    'edinburgh': 'EDI',
    'dublin': 'DUB',
    'walencja': 'VLC',
    'valencia': 'VLC',
    'neapol': 'NAP',
    'naples': 'NAP',
    'porto': 'OPO',
    'stambuł': 'IST',
    'istanbul': 'IST',
    'nicea': 'NCE',
    'nice': 'NCE',
    'monachium': 'MUC',
    'munich': 'MUC',
    'valletta': 'MLA',
    'malta': 'MLA',
    'reykjavik': 'KEF',
    'bari': 'BRI',
    'zadar': 'ZAD',
    'bolonia': 'BLQ',
    'bologna': 'BLQ',
    'alghero': 'AHO',
    'kotor': 'TIV',
    'lublana': 'LJU',
    'ljubljana': 'LJU',
    'bergen': 'BGO',
    'colmar': 'SXB',
    'sintra': 'LIS',
    'san sebastián': 'EAS',
    'san sebastian': 'EAS',
    'tallinn': 'TLL',
    'matera': 'BRI',
    'tromsø': 'TOS',
    'tromso': 'TOS',
  };

  for (const [key, code] of Object.entries(MAPPING)) {
    if (lookup.includes(key)) {
      return code;
    }
  }

  return 'WAW';
}

function formatDateStr(ymd: string) {

  const [y, m, d] = ymd.split('-');
  return `${d}.${m}.${y}`;
}

/**
 * Buduje zoptymalizowany plan zwiedzania (itinerary) dla sekcji Explore.
 * Zamiast losowego rozrzucania atrakcji lub duplikowania punktów,
 * atrakcje są geokodowane i uszeregowane za pomocą algorytmu 2-Opt TSP
 * (Problem Komiwojażera), dzięki czemu użytkownik porusza się najkrótszą,
 * ciągłą ścieżką w mieście bez niepotrzebnego zawracania w to samo miejsce.
 */
export function buildOptimizedExploreItinerary(
  attractionItems: Array<string | { name: string; lat?: number; lon?: number }>,
  tripDays: number,
  city: string
): TripDay[] {
  if (!attractionItems || attractionItems.length === 0) return [];

  // 1. Zbuduj unikalną listę obiektów GeoPoint ze współrzędnymi
  const seenNames = new Set<string>();
  const geoPoints: GeoPoint[] = [];

  for (let i = 0; i < attractionItems.length; i++) {
    const item = attractionItems[i];
    const name = typeof item === 'string' ? item : item?.name;
    const cleanName = (name || '').trim();
    if (!cleanName || seenNames.has(cleanName.toLowerCase())) continue;
    seenNames.add(cleanName.toLowerCase());

    let lat = typeof item === 'object' ? item.lat : undefined;
    let lon = typeof item === 'object' ? item.lon : undefined;

    if (lat === undefined || lon === undefined || isNaN(lat) || isNaN(lon)) {
      const resolved = resolvePointCoordinates(cleanName, [], city);
      lat = resolved.lat;
      lon = resolved.lon;
    }

    geoPoints.push({
      id: `attr_${i}`,
      title: cleanName,
      lat,
      lon,
    });
  }

  if (geoPoints.length === 0) return [];

  // 2. Optymalizacja trasy TSP (2-Opt) - ułożenie w kolejności geograficznej bez cofania się
  let orderedPoints = geoPoints;
  if (geoPoints.length >= 3) {
    const matrix = buildDistanceMatrix(geoPoints);
    const initialRoute = geoPoints.map((_, idx) => idx);
    const twoOpt = solveTwoOptTSP(initialRoute, matrix, false);
    orderedPoints = twoOpt.route.map((idx) => geoPoints[idx]);
  }

  // 3. Podział uporządkowanych punktów na kolejne dni wycieczki (ciągłe segmenty trasy)
  const daysCount = Math.max(1, tripDays);
  const totalAttractions = orderedPoints.length;
  const itinerary: TripDay[] = [];

  const dayThemes = [
    'Odkrywanie miasta i centrum',
    'Kultura, zabytki i historia',
    'Malownicze zakątki i architektura',
    'Spacer, relaks i lokalne smaki',
    'Najpiękniejsze panoramy i parki',
  ];

  for (let d = 0; d < daysCount; d++) {
    const startIdx = Math.floor((d * totalAttractions) / daysCount);
    let endIdx = Math.floor(((d + 1) * totalAttractions) / daysCount);

    // Gwarancja co najmniej 2–4 atrakcji na każdy dzień wycieczki
    if (endIdx - startIdx < 2 && totalAttractions >= daysCount * 2) {
      endIdx = Math.min(totalAttractions, startIdx + 2);
    }

    let dailySlice = orderedPoints.slice(startIdx, endIdx);

    // Jeśli punktów było mało i wycinek ma mniej niż 2 punkty, dopełniamy kolejnymi atrakcjami z puli
    if (dailySlice.length < 2 && totalAttractions >= 2) {
      const needed = 2 - dailySlice.length;
      for (let k = 0; k < needed; k++) {
        const nextPick = orderedPoints[(endIdx + k) % totalAttractions];
        if (nextPick && !dailySlice.some((p) => p.title.toLowerCase() === nextPick.title.toLowerCase())) {
          dailySlice.push(nextPick);
        }
      }
    } else if (dailySlice.length === 0 && orderedPoints[d % totalAttractions]) {
      dailySlice = [orderedPoints[d % totalAttractions]];
    }

    const theme = dayThemes[d % dayThemes.length];
    itinerary.push({
      day: d + 1,
      title: `Dzień ${d + 1}: ${theme}`,
      attractions: dailySlice.map((p) => p.title),
    });
  }

  return itinerary;
}

export function getFallbackRecommendations(userLat: number, userLon: number): LiveDestination[] {
  const tomorrow = new Date();
  tomorrow.setDate(tomorrow.getDate() + 1);
  const dayAfterTomorrow = new Date();
  dayAfterTomorrow.setDate(dayAfterTomorrow.getDate() + 3);

  const formatDate = (d: Date) => {
    const day = String(d.getDate()).padStart(2, '0');
    const month = String(d.getMonth() + 1).padStart(2, '0');
    const year = d.getFullYear();
    return `${day}.${month}.${year}`;
  };

  const startStr = formatDate(tomorrow);
  const endStr = formatDate(dayAfterTomorrow);

  const fallbackCities = [
    {
      id: 'rome_01',
      city: 'Rzym',
      country: 'Włochy',
      lat: 41.9028,
      lon: 12.4964,
      coverImage: '',
      shortDescription: 'Wieczne Miasto. Idealne na wyjazd, gdzie historia antyczna przeplata się z najlepszą kuchnią świata.',
      shortDescriptionEn: 'The Eternal City, where ancient history meets some of the world\'s best cuisine.',
      transportCode: 'ROM',
      attractions: ['Koloseum i Forum Romanum', 'Watykan i Bazylika św. Piotra', 'Fontanna di Trevi i Panteon'],
    },
    {
      id: 'bcn_01',
      city: 'Barcelona',
      country: 'Hiszpania',
      lat: 41.3851,
      lon: 2.1734,
      coverImage: '',
      shortDescription: 'Zjawiskowa architektura Gaudiego, relaks na plaży i tętniące życiem uliczki. Katalonia w pełnej krasie.',
      shortDescriptionEn: 'Gaudi architecture, relaxing beaches and lively streets in the heart of Catalonia.',
      transportCode: 'BCN',
      attractions: ['Sagrada Família', 'Park Güell', 'Dzielnica Gotycka (Barri Gòtic)'],
    },
    {
      id: 'krk_01',
      city: 'Kraków',
      country: 'Polska',
      lat: 50.0614,
      lon: 19.9366,
      coverImage: '',
      shortDescription: 'Historyczna stolica Polski. Odkryj sekrety dawnych królów i poczuj niezwykły klimat Kazimierza.',
      shortDescriptionEn: 'Poland\'s historic capital, full of royal history and the unique atmosphere of Kazimierz.',
      transportCode: 'KRK',
      attractions: ['Rynek Główny i Sukiennice', 'Zamek Królewski na Wawelu', 'Kazimierz (Dzielnica Żydowska)'],
    },
    {
      id: 'par_01',
      city: 'Paryż',
      country: 'Francja',
      lat: 48.8566,
      lon: 2.3522,
      coverImage: '',
      shortDescription: 'Światowa stolica miłości i sztuki. Miasto świateł zaprasza na spacery wzdłuż Sekwany i świeże rogaliki.',
      shortDescriptionEn: 'The city of lights and art, perfect for walks along the Seine and fresh croissants.',
      transportCode: 'PAR',
      attractions: ['Wieża Eiffla', 'Muzeum Luwr', 'Katedra Notre-Dame'],
    },
    {
      id: 'aho_01',
      city: 'Alghero',
      country: 'Włochy',
      lat: 40.5579,
      lon: 8.3193,
      coverImage: '',
      shortDescription: 'Katalońska perła Sardynii otoczona murami obronnymi, z widokiem na szmaragdowe morze i klify Capo Caccia.',
      shortDescriptionEn: 'Sardinia\'s Catalan gem with ancient sea walls, emerald waters and Capo Caccia cliffs.',
      transportCode: 'AHO',
      attractions: ['Stare Miasto z katalońskimi murami', 'Klify Capo Caccia', 'Grota Neptuna'],
      isOffTheBeatenPath: true,
    },
    {
      id: 'kotor_01',
      city: 'Kotor',
      country: 'Czarnogóra',
      lat: 42.4247,
      lon: 18.7712,
      coverImage: '',
      shortDescription: 'Zapierający dech w piersiach fiord południa (Boka Kotorska) ze średniowiecznymi murami pnącymi się po pionowych skałach.',
      shortDescriptionEn: 'Breathtaking southern fjord (Boka Kotorska) with medieval walls scaling dramatic limestone peaks.',
      transportCode: 'TIV',
      attractions: ['Starówka w Kotorze i Katedra św. Tryfona', 'Mury twierdzy San Giovanni', 'Zatoka Boka Kotorska'],
      isOffTheBeatenPath: true,
    },
    {
      id: 'lju_01',
      city: 'Lublana',
      country: 'Słowenia',
      lat: 46.0569,
      lon: 14.5058,
      coverImage: '',
      shortDescription: 'Jedna z najbardziej zielonych stolic Europy – zamek na wzgórzu, smoczy most i zaledwie 40 minut od bajkowego jeziora Bled.',
      shortDescriptionEn: 'One of Europe\'s greenest capitals – castle on a hill, Dragon Bridge and 40 min from Lake Bled.',
      transportCode: 'LJU',
      attractions: ['Zamek w Lublanie (Ljubljanski grad)', 'Potrójny Most i Smoczy Most', 'Park Tivoli'],
      isOffTheBeatenPath: true,
    },
    {
      id: 'snd_01',
      city: 'Sandomierz',
      country: 'Polska',
      lat: 50.6800,
      lon: 21.7500,
      coverImage: '',
      shortDescription: 'Mały Rzym na siedmiu lessowych wzgórzach z renesansowym rynkiem, tajemniczymi podziemiami i Wąwozem Królowej Jadwigi.',
      shortDescriptionEn: 'A picturesque historic town perched over the Vistula on seven loess hills with royal heritage.',
      transportCode: 'Sandomierz',
      attractions: ['Rynek i renesansowy Ratusz', 'Podziemna Trasa Turystyczna', 'Wąwóz Królowej Jadwigi'],
      isOffTheBeatenPath: true,
    },
    {
      id: 'kaz_01',
      city: 'Kazimierz Dolny',
      country: 'Polska',
      lat: 51.3235,
      lon: 21.9547,
      coverImage: '',
      shortDescription: 'Klimatyczne miasteczko artystów nad Wisłą – słynny rynek, Wąwóz Korzeniowy Dół, Góra Trzech Krzyży i pyszne koguty maślane.',
      shortDescriptionEn: 'An artistic historic town by the Vistula with a charming renaissance square, Root Loess Gorge and Three Crosses Hill.',
      transportCode: 'Kazimierz Dolny',
      attractions: ['Rynek i renesansowe kamienice Przybyłów', 'Wąwóz Korzeniowy Dół', 'Góra Trzech Krzyży', 'Ruiny Zamku Kazimierzowskiego i Baszta'],
      isDayTrip: true,
    },
    {
      id: 'zel_01',
      city: 'Żelazowa Wola',
      country: 'Polska',
      lat: 52.2570,
      lon: 20.3160,
      coverImage: '',
      shortDescription: 'Zielony wypad pod Warszawę: zabytkowy dworek i park Fryderyka Chopina oraz dziewicze ścieżki Kampinoskiego Parku Narodowego.',
      shortDescriptionEn: 'A peaceful green getaway near Warsaw: birthplace and manor park of Frédéric Chopin and wilderness trails of Kampinos National Park.',
      transportCode: 'Żelazowa Wola',
      attractions: ['Dworek Chopina i park krajobrazowy', 'Kampinoski Park Narodowy - Szlak Puszczański', 'Ośrodek Edukacyjny w Granicy'],
      isDayTrip: true,
    },
  ];

  const validFallbackCities = fallbackCities.filter(
    (c) => calculateDistanceKm(userLat, userLon, c.lat, c.lon) >= 20
  );
  const rawCitiesToUse = validFallbackCities.length > 0 ? validFallbackCities : fallbackCities;

  const seenFallback = new Set<string>();
  const citiesToUse: typeof fallbackCities = [];
  for (const c of rawCitiesToUse) {
    const key = c.city.toLowerCase().trim();
    if (!seenFallback.has(key)) {
      seenFallback.add(key);
      citiesToUse.push(c);
    }
  }

  // Bez prognozy sortujemy według odległości (najbliższe najpierw)
  const byDistance = [...citiesToUse].sort(
    (a, b) => calculateDistanceKm(userLat, userLon, a.lat, a.lon) - calculateDistanceKm(userLat, userLon, b.lat, b.lon)
  );

  return byDistance.map((c) => {
    const isDay = !!(c as any).isDayTrip;
    const distance = calculateDistanceKm(userLat, userLon, c.lat, c.lon);
    const recommendedTransport = isDay ? 'car' : determineTransport(distance);
    const durationDays = isDay ? 1 : 3;
    const endDateStr = isDay ? startStr : endStr;
    const flightDateStr = isDay ? `${startStr} (1 dzień)` : `${startStr} - ${endStr}`;

    return {
      id: c.id,
      city: c.city,
      country: c.country,
      lat: c.lat,
      lon: c.lon,
      coverImage: c.coverImage,
      shortDescription: c.shortDescription,
      shortDescriptionEn: (c as any).shortDescriptionEn,
      transportCode: c.transportCode,
      distanceKm: distance,
      recommendedTransport,
      hasPredefinedPlan: true,
      isDayTrip: isDay,
      nearestAirport: 'WAW',
      flightDate: flightDateStr,
      isOffTheBeatenPath: (c as any).isOffTheBeatenPath || false,
      // Brak prognozy: nie pokazujemy żadnej temperatury ani opisu pogody
      proposedTrip: {
        startDate: startStr,
        endDate: endDateStr,
        durationDays,
        isDayTrip: isDay,
        weatherSource: 'unavailable' as const,
        itinerary: buildOptimizedExploreItinerary(
          DEFAULT_ATTRACTIONS_BY_CITY[c.city] || c.attractions,
          durationDays,
          c.city
        ),
      },
    };
  });
}

// ETAP 2: Weryfikacja warunków atmosferycznych i wykluczenie anomalii pogodowych
export async function fetchCityWeather(
  dest: (typeof DESTINATION_POOL)[0],
  userLat: number,
  userLon: number,
  nearestAirportCode: string
): Promise<LiveDestination | null> {
  const distance = calculateDistanceKm(userLat, userLon, dest.lat, dest.lon);
  if (distance < 20) {
    // Nie proponujemy destynacji, w której użytkownik aktualnie się znajduje!
    return null;
  }

  const isDayTrip = !!dest.isDayTrip;
  const recommendedTransport = isDayTrip ? 'car' : determineTransport(distance);

  let minDays = 2;
  let maxDays = 3;
  if (isDayTrip) {
    minDays = 1;
    maxDays = 1;
  } else if (recommendedTransport === 'flight') {
    minDays = 3;
    maxDays = 4;
  } else if (recommendedTransport === 'car') {
    minDays = 1;
    maxDays = 2;
  }

  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), 4500);

  try {
    const weatherRes = await fetch(
      `https://api.openweathermap.org/data/2.5/forecast?lat=${dest.lat}&lon=${dest.lon}&appid=${WEATHER_API_KEY}&units=metric&lang=pl`,
      { signal: controller.signal }
    );
    clearTimeout(timeoutId);

    if (!weatherRes.ok) {
      return null;
    }

    const rawText = await weatherRes.text();
    if (!rawText || !rawText.trim()) {
      return null;
    }

    let weatherData: any;
    try {
      weatherData = JSON.parse(rawText);
    } catch {
      return null;
    }

    if (!weatherData?.list || !Array.isArray(weatherData.list) || weatherData.list.length === 0) {
      return null;
    }

    const dailyForecasts: Record<
      string,
      { temps: number[]; rain: boolean; hasSevereAnomaly: boolean; desc: string; icon: string }
    > = {};

    weatherData.list.forEach((item: any) => {
      const date = item.dt_txt?.split(' ')?.[0];
      if (!date) return;
      if (!dailyForecasts[date]) {
        dailyForecasts[date] = {
          temps: [],
          rain: false,
          hasSevereAnomaly: false,
          desc: item.weather?.[0]?.description || '',
          icon: item.weather?.[0]?.icon || '01d',
        };
      }
      if (typeof item.main?.temp === 'number') {
        dailyForecasts[date].temps.push(item.main.temp);
        // Anomalia temperatur (mróz poniżej -10C lub skrajny upał powyżej 40C)
        if (item.main.temp < -10 || item.main.temp > 40) {
          dailyForecasts[date].hasSevereAnomaly = true;
        }
      }
      const weatherId = item.weather?.[0]?.id || 800;
      if (weatherId >= 200 && weatherId < 700) {
        dailyForecasts[date].rain = true;
      }
      // ETAP 2: Wykluczenie anomalii pogodowych: burze, gwałtowne ulewy, zamiecie śnieżne, nawałnice
      if (
        (weatherId >= 200 && weatherId < 300) || // Burze z piorunami
        (weatherId >= 502 && weatherId < 600) || // Gwałtowne ulewy / oberwania chmury
        (weatherId >= 601 && weatherId < 700) || // Ciężkie opady śniegu / zamiecie
        weatherId === 781                       // Tornado / trąba powietrzna
      ) {
        dailyForecasts[date].hasSevereAnomaly = true;
      }
    });

    const days = Object.keys(dailyForecasts).sort();
    if (days.length <= minDays) return null;

    let bestStartIdx = 1;
    let finalDuration = minDays;
    let foundPerfect = false;

    const maxAllowedStart = Math.min(2, days.length - minDays);

    for (let i = 1; i <= maxAllowedStart; i++) {
      let rainFreeDays = 0;
      let anomalyEncountered = false;
      for (let j = 0; j < maxDays; j++) {
        const targetDay = days[i + j];
        if (!targetDay) break;
        if (dailyForecasts[targetDay].hasSevereAnomaly) {
          anomalyEncountered = true;
          break;
        }
        if (!dailyForecasts[targetDay].rain) {
          rainFreeDays++;
        } else {
          break;
        }
      }

      if (!anomalyEncountered && rainFreeDays >= minDays) {
        bestStartIdx = i;
        finalDuration = isDayTrip ? 1 : rainFreeDays;
        foundPerfect = true;
        break;
      }
    }

    if (!foundPerfect) {
      bestStartIdx = 1;
      finalDuration = minDays;
    }

    // Wykluczamy destynację jeśli w wybranym terminie panuje anomalia pogodowa
    let windowHasAnomaly = false;
    for (let i = 0; i < finalDuration; i++) {
      const d = days[bestStartIdx + i];
      if (d && dailyForecasts[d]?.hasSevereAnomaly) {
        windowHasAnomaly = true;
        break;
      }
    }
    if (windowHasAnomaly) {
      // Odrzucamy destynację ze względu na anomalię (zgodnie z Etapem 2)
      return null;
    }

    if (bestStartIdx + finalDuration > days.length) {
      finalDuration = Math.max(1, days.length - bestStartIdx);
    }

    const startStr = days[bestStartIdx];
    const endStr = isDayTrip ? startStr : days[bestStartIdx + finalDuration - 1];

    // Średnia z maksimów dni w oknie; dni bez pomiarów pomijamy (zamiast podstawiać stałą wartość).
    // Gdy okno nie ma żadnych pomiarów, bierzemy średnią z całej dostępnej prognozy.
    const dayMax = (day: string) => {
      const temps = dailyForecasts[day]?.temps || [];
      return temps.length > 0 ? Math.max(...temps) : null;
    };
    const average = (values: number[]) =>
      values.length > 0 ? Math.round(values.reduce((acc, v) => acc + v, 0) / values.length) : undefined;
    const windowMaxes: number[] = [];
    for (let i = 0; i < finalDuration; i++) {
      const value = dayMax(days[bestStartIdx + i]);
      if (value !== null) windowMaxes.push(value);
    }
    const avgTemp =
      average(windowMaxes) ??
      average(days.map(dayMax).filter((v): v is number => v !== null));
    const condition = foundPerfect ? 'Bez opadów, idealnie na zwiedzanie' : 'Mogą wystąpić opady - weź parasol';

    // ETAP 3: Weryfikacja bazy predefiniowanych szablonów wycieczek
    const hasPredefinedPlan = CITIES_WITH_PREDEFINED_PLANS.has(dest.city);

    let itinerary: TripDay[] = [];
    if (hasPredefinedPlan) {
      const pool = DEFAULT_ATTRACTIONS_BY_CITY[dest.city] || [
        'Stare Miasto i Rynek',
        'Zabytkowy pałac lub zamek',
        'Lokalne muzeum sztuki',
        'Deptak spacerowy i kawiarnie',
      ];
      itinerary = buildOptimizedExploreItinerary(pool, finalDuration, dest.city);
    }

    const proposedTrip: ProposedTrip = {
      startDate: formatDateStr(startStr),
      endDate: formatDateStr(endStr),
      durationDays: finalDuration,
      isDayTrip,
      weatherSource: avgTemp === undefined ? 'unavailable' : 'forecast',
      estimatedTemp: avgTemp,
      condition: avgTemp === undefined ? undefined : condition,
      itinerary,
    };

    const firstDayTemps = dailyForecasts[startStr]?.temps || [];
    const firstDayMaxTemp = firstDayTemps.length > 0 ? Math.max(...firstDayTemps) : avgTemp;
    const hasFirstDayWeather = typeof firstDayMaxTemp === 'number';

    return {
      ...dest,
      distanceKm: distance,
      recommendedTransport,
      hasPredefinedPlan,
      isDayTrip,
      nearestAirport: nearestAirportCode,
      flightDate: isDayTrip ? `${formatDateStr(startStr)} (1 dzień)` : `${formatDateStr(startStr)} - ${formatDateStr(endStr)}`,
      isOffTheBeatenPath: dest.isOffTheBeatenPath,
      proposedTrip,
      weather: hasFirstDayWeather
        ? {
            temp: Math.round(firstDayMaxTemp as number),
            condition: dailyForecasts[startStr]?.desc || condition,
            icon: `https://openweathermap.org/img/wn/${dailyForecasts[startStr]?.icon || '01d'}@2x.png`,
          }
        : undefined,
    };
  } catch {
    clearTimeout(timeoutId);
    return null;
  }
}

export async function generateLiveRecommendations(): Promise<LiveDestination[]> {
  let userLat = 52.2297; // Domyślnie Warszawa
  let userLon = 21.0122;

  try {
    let { status } = await Location.requestForegroundPermissionsAsync();
    if (status === 'granted') {
      let location = await Location.getCurrentPositionAsync({});
      const lat = location.coords.latitude;
      const lon = location.coords.longitude;
      // Sprawdzamy czy lokalizacja znajduje się w granicach Polski.
      // Domyślny emulator Androida zwraca koordynaty Mountain View w Kalifornii (37.42, -122.08),
      // co fałszowało najbliższe lotnisko (Gdańsk po ortodromie leży bliżej Ameryki niż Warszawa).
      const isInPoland = lat >= 49.0 && lat <= 55.0 && lon >= 14.0 && lon <= 25.0;
      if (isInPoland) {
        userLat = lat;
        userLon = lon;
      } else {
        userLat = 52.2297; // Domyślnie Warszawa
        userLon = 21.0122;
      }
    }
  } catch (e) {
    console.warn("Brak GPS, używam lokalizacji domyślnej (Warszawa).");
  }

  
  const nearestAirport = findNearestAirport(userLat, userLon);

  const validPool = DESTINATION_POOL.filter(
    (dest) => calculateDistanceKm(userLat, userLon, dest.lat, dest.lon) >= 20
  );

  const dayTripPool = validPool.filter((dest) => !!(dest as any).isDayTrip);
  const readyFlightPool = validPool.filter(
    (dest) => CITIES_WITH_PREDEFINED_PLANS.has(dest.city) && !(dest as any).isDayTrip && calculateDistanceKm(userLat, userLon, dest.lat, dest.lon) > 550
  );
  const regionalReadyPool = validPool.filter(
    (dest) => CITIES_WITH_PREDEFINED_PLANS.has(dest.city) && !(dest as any).isDayTrip && calculateDistanceKm(userLat, userLon, dest.lat, dest.lon) <= 550
  );
  const nonTemplatePool = validPool.filter((dest) => !CITIES_WITH_PREDEFINED_PLANS.has(dest.city));

  const shuffle = <T>(arr: T[]): T[] => [...arr].sort(() => Math.random() - 0.5);

  // Dobieramy pulę unikalnych kandydatów (bez powtórzeń miast!) do weryfikacji pogodowej (~26 miast)
  const candidateBatch: typeof DESTINATION_POOL = [];
  const seenCandidateCities = new Set<string>();

  const addCandidates = (pool: typeof DESTINATION_POOL, limit: number) => {
    let count = 0;
    for (const c of shuffle(pool)) {
      const key = c.city.toLowerCase().trim();
      if (!seenCandidateCities.has(key)) {
        seenCandidateCities.add(key);
        candidateBatch.push(c);
        count++;
        if (count >= limit) break;
      }
    }
  };

  addCandidates(readyFlightPool, 10);
  addCandidates(dayTripPool, 6);
  addCandidates(regionalReadyPool, 6);
  addCandidates(nonTemplatePool, 4);

  for (const c of shuffle(validPool)) {
    const key = c.city.toLowerCase().trim();
    if (!seenCandidateCities.has(key)) {
      seenCandidateCities.add(key);
      candidateBatch.push(c);
      if (candidateBatch.length >= 26) break;
    }
  }

  // ETAP 2: Równoległa weryfikacja pogody i wykluczenie anomalii atmosferycznych
  const results = await Promise.allSettled(
    candidateBatch.map((dest) => fetchCityWeather(dest, userLat, userLon, nearestAirport.code))
  );

  const weatherPassed: LiveDestination[] = [];
  const seenWeatherCities = new Set<string>();
  for (const res of results) {
    if (res.status === 'fulfilled' && res.value) {
      const key = res.value.city.toLowerCase().trim();
      if (!seenWeatherCities.has(key)) {
        seenWeatherCities.add(key);
        weatherPassed.push(res.value);
      }
    }
  }

  // Jeśli brak wyników (brak sieci / skrajne anomalie), zwracamy bezpieczny fallback
  if (weatherPassed.length === 0) {
    return getFallbackRecommendations(userLat, userLon);
  }

  // Sortujemy po warunkach pogodowych (słoneczne i najprzyjemniejsza temperatura)
  weatherPassed.sort((a, b) => {
    const isClearA = a.proposedTrip?.condition?.includes('Bez opadów') ? 10 : 0;
    const isClearB = b.proposedTrip?.condition?.includes('Bez opadów') ? 10 : 0;
    const scoreA = (a.proposedTrip?.estimatedTemp || 0) + isClearA;
    const scoreB = (b.proposedTrip?.estimatedTemp || 0) + isClearB;
    return scoreB - scoreA;
  });

  // Dobieramy zróżnicowaną listę rekomendacji (16 miast),
  // gwarantując obecność gotowych planów lotniczych, jednodniówek bez noclegu autem i wypadów regionalnych:
  const selectedCities: LiveDestination[] = [];
  const seenSelectedCities = new Set<string>();

  const pickFromCategory = (filterFn: (d: LiveDestination) => boolean, count: number) => {
    const matching = weatherPassed.filter(filterFn);
    let added = 0;
    for (const d of matching) {
      const key = d.city.toLowerCase().trim();
      if (!seenSelectedCities.has(key)) {
        seenSelectedCities.add(key);
        selectedCities.push(d);
        added++;
        if (added >= count) break;
      }
    }
  };

  // 1. Minimum 5 gotowych planów lotniczych (Rzym, Barcelona, Paryż, Lizbona itd.)
  pickFromCategory((d) => d.hasPredefinedPlan && !d.isDayTrip && d.recommendedTransport === 'flight', 5);
  // 2. Minimum 4 jednodniówki bez noclegu autem (Kazimierz Dolny, Żelazowa Wola, Ojcowski Park itd.)
  pickFromCategory((d) => !!d.isDayTrip, 4);
  // 3. Minimum 3 gotowe wyjazdy regionalne (Gdańsk, Kraków, Toruń, Zakopane itd.)
  pickFromCategory((d) => d.hasPredefinedPlan && !d.isDayTrip && d.recommendedTransport !== 'flight', 3);
  // 4. Minimum 2 destynacje do ułożenia własnego planu w kreatorze (Bari, Zadar itd.)
  pickFromCategory((d) => !d.hasPredefinedPlan, 2);
  // 5. Dopełniamy pozostałymi najlepszymi pogodowo destynacjami do 16
  for (const d of weatherPassed) {
    const key = d.city.toLowerCase().trim();
    if (!seenSelectedCities.has(key)) {
      seenSelectedCities.add(key);
      selectedCities.push(d);
      if (selectedCities.length >= 16) break;
    }
  }

  const topCities = selectedCities.slice(0, 16);

  const finalRecommendations = await Promise.all(
    topCities.map(async (dest) => {
      // 1. Pobieramy prawdziwe zdjęcie lokalizacji z Google Places (bez zdjęć zastępczych)
      try {
        const googlePhoto = await fetchCityGooglePhoto(dest.city, dest.lat, dest.lon, dest.country);
        if (googlePhoto) {
          dest.coverImage = googlePhoto;
        }
      } catch (e) {
        console.warn(`[Places Photo] Błąd dla ${dest.city}:`, e);
      }

      // 2. Dla miast z predefiniowanym planem, pobieramy najpopularniejsze atrakcje z Places
      if (dest.hasPredefinedPlan && GOOGLE_API_KEY && !GOOGLE_API_KEY.includes('TYMCZASOWY')) {
        try {
          const placesRes = await fetchWithTimeout(
            `https://maps.googleapis.com/maps/api/place/nearbysearch/json?location=${dest.lat},${dest.lon}&radius=15000&type=tourist_attraction&key=${GOOGLE_API_KEY}`,
            3500
          );
          const placesData = await placesRes.json();

          if (placesData.status === 'OK' && Array.isArray(placesData.results) && placesData.results.length > 0) {
            const excludedKeywords = ['zoo', 'safari', 'aquarium', 'oceanarium', 'papugarnia', 'fokarium', 'zwierząt', 'animal'];
            const excludedTypes = new Set(['zoo', 'aquarium', 'amusement_park', 'bowling_alley', 'campground', 'casino', 'pet_store', 'rv_park']);

            const cleanPlaces = placesData.results.filter((p: any) => {
              const nameLower = (p.name || '').toLowerCase();
              const hasBadKeyword = excludedKeywords.some(kw => nameLower.includes(kw));
              const hasBadType = Array.isArray(p.types) && p.types.some((t: string) => excludedTypes.has(t));
              return !hasBadKeyword && !hasBadType;
            });

            const poolToUse = cleanPlaces.length > 0 ? cleanPlaces : placesData.results;
            const sortedPlaces = poolToUse.sort(
              (a: any, b: any) => (b.user_ratings_total || 0) - (a.user_ratings_total || 0)
            );

            const tripDays = dest.proposedTrip?.durationDays || 2;
            const placesNeeded = tripDays * 3;
            const topPlaces = sortedPlaces.slice(0, placesNeeded);

            const totalReviews = topPlaces.reduce((acc: number, val: any) => acc + (val.user_ratings_total || 0), 0);
            const avgReviewsPerDay = totalReviews / tripDays;

            let crowdLevel = 'Umiarkowany ruch turystyczny';
            if (avgReviewsPerDay > 50000) crowdLevel = 'Bardzo popularne (duży tłum) - rezerwuj bilety wcześniej!';
            else if (avgReviewsPerDay < 15000) crowdLevel = 'Spokojniejsza okolica, mniej turystów';

            const placesWithCoords = topPlaces.map((p: any) => ({
              name: p.name,
              lat: p.geometry?.location?.lat,
              lon: p.geometry?.location?.lng,
            }));

            // Uzupełniamy pulę z DEFAULT_ATTRACTIONS_BY_CITY, aby zagwarantować 2-4 atrakcje na każdy dzień
            const cityDefaults = DEFAULT_ATTRACTIONS_BY_CITY[dest.city] || [];
            for (const defAttr of cityDefaults) {
              if (
                !placesWithCoords.some(
                  (p: any) =>
                    p.name.toLowerCase().includes(defAttr.toLowerCase()) ||
                    defAttr.toLowerCase().includes(p.name.toLowerCase())
                )
              ) {
                placesWithCoords.push({ name: defAttr });
              }
            }

            const itinerary = buildOptimizedExploreItinerary(placesWithCoords, tripDays, dest.city);

            if (dest.proposedTrip) {
              dest.proposedTrip.crowdLevel = crowdLevel;
              if (itinerary.length > 0) {
                dest.proposedTrip.itinerary = itinerary;
              }
            }
          }
        } catch (e) {
          // cichy fallback do istniejącego szablonu
        }
      }

      return dest;
    })
  );

  const resultsToReturn = finalRecommendations.length > 0 ? finalRecommendations : getFallbackRecommendations(userLat, userLon);

  // Zapisujemy w trwałym cache AsyncStorage dla błyskawicznego otwierania
  try {
    await AsyncStorage.setItem(EXPLORE_CACHE_KEY, JSON.stringify(resultsToReturn));
  } catch {}

  return resultsToReturn;
}

/**
 * Zwraca zlokalizowany opis destynacji (polski lub angielski) z uwzględnieniem
 * pól shortDescriptionEn, słowników i bezpiecznych fallbacków.
 */
export function getLocalizedDestinationDescription(
  dest: { city: string; shortDescription: string; shortDescriptionEn?: string },
  language: 'pl' | 'en'
): string {
  if (language === 'en') {
    return dest.shortDescriptionEn || dest.shortDescription;
  }
  return dest.shortDescription;
}
