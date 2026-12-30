export interface CalibrationFactoid {
	readonly id: number;
	readonly key: string;
	readonly question: string;
	readonly answer: number;
	readonly unit: string;
}

export type CompactFactoidTuple = readonly [
	id: number,
	question: string,
	answer: number,
	unit: string,
];

export const CALIBRATION_FACTOID_COUNT = 200;

export function computeCalibrationQuestionKey(question: string, unit: string): string {
	const normQuestion = question
		.replace(/[\s\u00A0]+/g, ' ')
		.trim()
		.toLowerCase();
	const normUnit = unit
		.replace(/[\s\u00A0]+/g, ' ')
		.trim()
		.toLowerCase();
	const payload = `${normQuestion}\0${normUnit}`;
	let hash = 0x811c9dc5;
	for (let i = 0; i < payload.length; i++) {
		const code = payload.charCodeAt(i);
		hash ^= code & 0xff;
		hash = Math.imul(hash, 0x01000193) >>> 0;
		if (code > 0xff) {
			hash ^= code >>> 8;
			hash = Math.imul(hash, 0x01000193) >>> 0;
		}
	}
	return (hash >>> 0).toString(16).padStart(8, '0');
}

export function inflateFactoidTuples(
	tuples: readonly CompactFactoidTuple[],
): readonly CalibrationFactoid[] {
	return Object.freeze(
		tuples.map(([id, question, answer, unit]) =>
			Object.freeze({
				id,
				key: computeCalibrationQuestionKey(question, unit),
				question,
				answer,
				unit,
			}),
		),
	);
}

// prettier-ignore
export const CALIBRATION_FACTOIDS_A: readonly CalibrationFactoid[] = inflateFactoidTuples([
	[1, 'Year the Apollo 11 Lunar Module landed on the Moon', 1969, 'year'],
	[2, 'Speed of light in a vacuum, in kilometers per second (exact SI value, rounded to the nearest integer)', 299792, 'km/s'],
	[3, 'Mean radius of the Earth, in kilometers (IUGG standard value)', 6371, 'km'],
	[4, "Orbital period of Halley's Comet in its 1910-to-1986 return, rounded to the nearest whole year", 76, 'years'],
	[5, 'Year Pluto was discovered by Clyde Tombaugh at Lowell Observatory', 1930, 'year'],
	[6, 'Boiling point of pure water at 1 standard atmosphere (101.325 kPa), in degrees Fahrenheit', 212, '°F'],
	[7, 'Atomic number (number of protons) of gold (Au)', 79, 'protons'],
	[8, 'Year Sputnik 1, the first artificial Earth satellite, was launched', 1957, 'year'],
	[9, 'Number of moons orbiting Mars', 2, 'moons'],
	[10, 'Absolute zero on the Celsius scale, rounded to the nearest integer', -273, '°C'],
	[11, 'Official elevation of Mount Everest (2020 joint Nepal–China survey), rounded to the nearest meter', 8849, 'm'],
	[12, 'Depth of the Challenger Deep in the Mariana Trench (NOAA 2010–2021 estimate), rounded to the nearest hundred meters', 10900, 'm'],
	[13, 'Number of sovereign UN Member States (as of 2026)', 193, 'member states'],
	[14, 'Latitude of the Tropic of Cancer in degrees north, rounded to the nearest whole degree', 23, '°N'],
	[15, 'Surface area of Lake Superior, in square kilometers', 82100, 'km²'],
	[16, 'Number of official standard time zones used across mainland China', 1, 'time zones'],
	[17, 'Elevation of the Dead Sea shoreline below sea level as of 2025, in meters below sea level (positive number)', 440, 'm below sea level'],
	[18, 'Year the Panama Canal officially opened to commercial ship traffic', 1914, 'year'],
	[19, 'Great-circle distance between London Heathrow (LHR) and New York JFK airports, rounded to the nearest 10 kilometers', 5540, 'km'],
	[20, 'Number of US states that border the Pacific Ocean (including Alaska and Hawaii)', 5, 'states'],
	[21, 'Year Johannes Gutenberg completed printing the 42-line Gutenberg Bible (scholarly completion date)', 1455, 'year'],
	[22, 'Year the Berlin Wall fell (borders opened on November 9)', 1989, 'year'],
	[23, 'Year the RMS Titanic sank in the North Atlantic', 1912, 'year'],
	[24, 'Year the Wright brothers made their first powered airplane flight at Kitty Hawk', 1903, 'year'],
	[25, 'Year the Magna Carta was sealed by King John at Runnymede', 1215, 'year'],
	[26, 'Year the French Revolution began with the storming of the Bastille', 1789, 'year'],
	[27, 'Year Constantinople fell to the Ottoman Empire under Mehmed II', 1453, 'year'],
	[28, 'Year the first modern Olympic Games were held in Athens', 1896, 'year'],
	[29, 'Year Alexander Fleming discovered penicillin', 1928, 'year'],
	[30, 'Year the Transcontinental Railroad was completed at Promontory Summit, Utah', 1869, 'year'],
	[31, 'Number of bones in a typical adult human skeleton', 206, 'bones'],
	[32, 'Total number of chromosomes in a normal human somatic (diploid) cell', 46, 'chromosomes'],
	[33, 'Number of permanent teeth in a full adult human set (including wisdom teeth)', 32, 'teeth'],
	[34, 'Gestation period of an African bush elephant, in months', 22, 'months'],
	[35, 'Number of cervical (neck) vertebrae in a giraffe', 7, 'vertebrae'],
	[36, 'Number of hearts in a common octopus', 3, 'hearts'],
	[37, "Year James Watson, Francis Crick, Maurice Wilkins, and Rosalind Franklin's X-ray work led to the published double-helix structure of DNA in Nature", 1953, 'year'],
	[38, 'Height of Hyperion, the tallest known living tree (coast redwood, measured 2019), rounded to the nearest meter', 116, 'm'],
	[39, "Average resting human body temperature on Carl Wunderlich's classic scale, in degrees Celsius", 37, '°C'],
	[40, 'Number of pairs of ribs in a typical human rib cage', 12, 'pairs'],
	[41, 'Total height of the Eiffel Tower including its tip antenna (since 2022), in meters', 330, 'm'],
	[42, 'Total height of the Eiffel Tower including its tip antenna (since 2022), rounded to the nearest foot', 1083, 'ft'],
	[43, 'Year the Statue of Liberty was dedicated in New York Harbor', 1886, 'year'],
	[44, 'Architectural height of the Burj Khalifa in Dubai, rounded to the nearest meter', 828, 'm'],
	[45, 'Year the Golden Gate Bridge in San Francisco opened to traffic', 1937, 'year'],
	[46, 'Number of above-ground stories in the Empire State Building (excluding spire)', 102, 'stories'],
	[47, 'Year the Sydney Opera House was formally opened by Queen Elizabeth II', 1973, 'year'],
	[48, 'Height of the Washington Monument in Washington, D.C., rounded to the nearest foot', 555, 'ft'],
	[49, 'Year the Channel Tunnel (Chunnel) between the UK and France officially opened', 1994, 'year'],
	[50, 'Number of columns in the outer colonnade (peristyle) of the Parthenon in Athens', 46, 'columns'],
	[51, 'Number of keys on a standard modern full-size piano', 88, 'keys'],
	[52, "Number of sonnets in William Shakespeare's 1609 quarto collection", 154, 'sonnets'],
	[53, "Year Mary Shelley's novel Frankenstein was first published (anonymously in London)", 1818, 'year'],
	[54, 'Number of numbered symphonies completed by Ludwig van Beethoven', 9, 'symphonies'],
	[55, "Year George Orwell's novel Nineteen Eighty-Four was first published", 1949, 'year'],
	[56, 'Number of strings on a standard orchestral concert violin', 4, 'strings'],
	[57, 'Year Miguel de Cervantes published Part One of Don Quixote', 1605, 'year'],
	[58, 'Number of lines in a traditional Shakespearean (or Petrarchan) sonnet', 14, 'lines'],
	[59, "Year Herman Melville's novel Moby-Dick was first published", 1851, 'year'],
	[60, "Number of tales actually told in Geoffrey Chaucer's unfinished The Canterbury Tales", 24, 'tales'],
	[61, 'Total number of confirmed chemical elements on the IUPAC periodic table (as of 2026, hydrogen through oganesson)', 118, 'elements'],
	[62, 'Atomic number (number of protons) of carbon (C)', 6, 'protons'],
	[63, 'Atomic number (number of protons) of uranium (U)', 92, 'protons'],
	[64, 'Melting point of pure gold at standard atmospheric pressure, rounded to the nearest degree Celsius', 1064, '°C'],
	[65, 'Temperature where the Celsius and Fahrenheit scales read the exact same number', -40, 'degrees'],
	[66, 'Percentage of dry Earth atmosphere by volume that is nitrogen (N₂), rounded to the nearest whole percent', 78, '%'],
	[67, 'Hardness of diamond on the classic Mohs mineral hardness scale', 10, 'Mohs scale'],
	[68, 'Freezing point of pure mercury at standard atmospheric pressure, rounded to the nearest degree Celsius', -39, '°C'],
	[69, 'Number of carbon atoms in a single Buckminsterfullerene ("buckyball") molecule', 60, 'atoms'],
	[70, 'Year Dmitri Mendeleev first published his periodic system of elements', 1869, 'year'],
	[71, 'Year the World Wide Web was first made publicly available on the Internet by Tim Berners-Lee', 1991, 'year'],
	[72, 'Number of bits in an IPv6 network address', 128, 'bits'],
	[73, 'Year the original Apple Macintosh 128K personal computer went on sale', 1984, 'year'],
	[74, 'Standard TCP port number for unencrypted HTTP web traffic', 80, 'port'],
	[75, 'Year the UNIX epoch begins (00:00:00 UTC on January 1)', 1970, 'year'],
	[76, 'Year the transistor was invented by Bardeen, Brattain, and Shockley at Bell Labs', 1947, 'year'],
	[77, 'Maximum value of an unsigned 8-bit integer (one byte)', 255, 'integer'],
	[78, 'Year Wikipedia was launched by Jimmy Wales and Larry Sanger', 2001, 'year'],
	[79, 'Year the first iPhone went on sale in the United States', 2007, 'year'],
	[80, 'Number of printable plus control characters in standard 7-bit US-ASCII', 128, 'characters'],
	[81, 'Official length of an Olympic marathon race, rounded to the nearest whole kilometer', 42, 'km'],
	[82, 'Number of squares on a standard chessboard', 64, 'squares'],
	[83, 'Number of intersections (playable points) on a standard 19×19 Go board', 361, 'points'],
	[84, 'Height of a regulation NBA / FIBA basketball hoop rim above the court floor, in feet', 10, 'ft'],
	[85, "Distance between the pitcher's rubber and the rear point of home plate in Major League Baseball, rounded to the nearest whole foot", 61, 'ft'],
	[86, 'Length of an Olympic-size swimming pool, in meters', 50, 'm'],
	[87, 'Year Roger Bannister ran the first sub-four-minute mile', 1954, 'year'],
	[88, 'Maximum possible score in a single standard game of ten-pin bowling', 300, 'points'],
	[89, 'Number of players on the field for one team in a standard association football (soccer) match', 11, 'players'],
	[90, 'Total number of pips (spots) on a single standard six-sided die', 21, 'pips'],
	[91, 'Mean distance from the Earth to the Sun (1 astronomical unit), rounded to the nearest million kilometers', 150, 'million km'],
	[92, 'Mean distance from the Earth to the Moon, rounded to the nearest thousand kilometers', 384, 'thousand km'],
	[93, 'Year the Hubble Space Telescope was launched aboard Space Shuttle Discovery', 1990, 'year'],
	[94, 'Year Voyager 1 was launched by NASA', 1977, 'year'],
	[95, 'Orbital period of Jupiter around the Sun, rounded to the nearest whole Earth year', 12, 'Earth years'],
	[96, 'Year Yuri Gagarin became the first human in outer space aboard Vostok 1', 1961, 'year'],
	[97, "Surface gravity on the Moon as a percentage of Earth's surface gravity, rounded to the nearest whole percent", 17, '%'],
	[98, 'Year the James Webb Space Telescope (JWST) was launched', 2021, 'year'],
	[99, 'Number of planets in our Solar System officially recognized by the International Astronomical Union (since 2006)', 8, 'planets'],
	[100, 'Light-travel time from the Sun to the Earth at 1 astronomical unit, rounded to the nearest whole minute', 8, 'minutes'],
]);
