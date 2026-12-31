// Approximate city-centre coordinates, used to estimate distance and to find
// trucks that pass near a pickup. [name, state, lat, lng]
const rows = [
  ['Aba', 'Abia', 5.11, 7.37], ['Abakaliki', 'Ebonyi', 6.32, 8.11], ['Abeokuta', 'Ogun', 7.16, 3.35],
  ['Abuja', 'FCT', 9.06, 7.49], ['Ado-Ekiti', 'Ekiti', 7.62, 5.22], ['Akure', 'Ondo', 7.25, 5.21],
  ['Asaba', 'Delta', 6.20, 6.73], ['Awka', 'Anambra', 6.21, 7.07], ['Bauchi', 'Bauchi', 10.31, 9.84],
  ['Benin City', 'Edo', 6.34, 5.62], ['Birnin Kebbi', 'Kebbi', 12.45, 4.20], ['Calabar', 'Cross River', 4.96, 8.33],
  ['Damaturu', 'Yobe', 11.75, 11.96], ['Dutse', 'Jigawa', 11.76, 9.34], ['Enugu', 'Enugu', 6.45, 7.50],
  ['Funtua', 'Katsina', 11.52, 7.31], ['Gombe', 'Gombe', 10.29, 11.17], ['Gusau', 'Zamfara', 12.17, 6.66],
  ['Ibadan', 'Oyo', 7.38, 3.95], ['Ilorin', 'Kwara', 8.50, 4.55], ['Jalingo', 'Taraba', 8.89, 11.36],
  ['Jos', 'Plateau', 9.90, 8.86], ['Kaduna', 'Kaduna', 10.52, 7.44], ['Kano', 'Kano', 12.00, 8.52],
  ['Katsina', 'Katsina', 12.99, 7.60], ['Lafia', 'Nasarawa', 8.49, 8.52], ['Lagos', 'Lagos', 6.52, 3.38],
  ['Lokoja', 'Kogi', 7.80, 6.74], ['Maiduguri', 'Borno', 11.83, 13.15], ['Makurdi', 'Benue', 7.73, 8.54],
  ['Minna', 'Niger', 9.61, 6.55], ['Nnewi', 'Anambra', 6.02, 6.92], ['Ogbomoso', 'Oyo', 8.13, 4.25],
  ['Onitsha', 'Anambra', 6.15, 6.79], ['Ore', 'Ondo', 6.75, 4.88], ['Osogbo', 'Osun', 7.77, 4.56],
  ['Owerri', 'Imo', 5.48, 7.03], ['Port Harcourt', 'Rivers', 4.82, 7.03], ['Sagamu', 'Ogun', 6.84, 3.65],
  ['Sokoto', 'Sokoto', 13.06, 5.24], ['Umuahia', 'Abia', 5.53, 7.49], ['Uyo', 'Akwa Ibom', 5.04, 7.91],
  ['Warri', 'Delta', 5.52, 5.75], ['Yenagoa', 'Bayelsa', 4.93, 6.26], ['Yola', 'Adamawa', 9.21, 12.48],
  ['Zaria', 'Kaduna', 11.09, 7.72],
];

export const cities = rows.map(([name, state, lat, lng]) => ({ name, state, lat, lng }));
export const cityByName = new Map(cities.map((c) => [c.name, c]));
