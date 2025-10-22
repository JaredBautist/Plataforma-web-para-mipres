const express = require('express');
const cors = require('cors');
const axios = require('axios');
const jwt = require('jsonwebtoken');
const rateLimit = require('express-rate-limit');

const app = express();
const PORT = process.env.PORT || 3001;


// Middleware
app.use(cors());
app.use(express.json());

// Rate limiting
const limiter = rateLimit({
  windowMs: 15 * 60 * 1000, // 15 minutes
  max: 100 // limit each IP to 100 requests per windowMs
});
app.use(limiter);

// JWT Secret (in production, use environment variable)
const JWT_SECRET = process.env.JWT_SECRET || 'your-secret-key-here';

// MIPRES API Base URLs
const MIPRES_BASE_URL = 'https://wsmipres.sispro.gov.co/WSSUMMIPRESNOPBS';
const MIPRES_FAC_BASE_URL = 'https://wsmipres.sispro.gov.co/WSFACMIPRESNOPBS';

// Authentication middleware
const authenticateToken = (req, res, next) => {
  const authHeader = req.headers['authorization'];
  const token = authHeader && authHeader.split(' ')[1];

  if (!token) {
    return res.status(401).json({ error: 'Token de acceso requerido' });
  }

  jwt.verify(token, JWT_SECRET, (err, user) => {
    if (err) {
      return res.status(403).json({ error: 'Token inválido' });
    }
    req.user = user;
    next();
  });
};

// Helper function to make API requests with error handling
const makeApiRequest = async (url, method, data = null, headers = {}) => {
  try {
    const config = {
      method,
      url,
      headers: {
        'Content-Type': 'application/json',
        'Accept': 'application/json',
        ...headers
      }
    };

    if (data && (method === 'POST' || method === 'PUT')) {
      config.data = data;
    }

    const response = await axios(config);
    return {
      success: true,
      status: response.status,
      data: response.data,
      headers: response.headers
    };
  } catch (error) {
    console.error('API Request Error:', error.response?.data || error.message);
    return {
      success: false,
      status: error.response?.status || 500,
      data: error.response?.data || { error: error.message },
      headers: error.response?.headers || {}
    };
  }
};

// Routes

// Login endpoint (mock for now)
app.post('/api/login', (req, res) => {
  const { username, password } = req.body;
  
  // In production, validate credentials against your user database
  if (username && password) {
    const token = jwt.sign({ username }, JWT_SECRET, { expiresIn: '24h' });
    res.json({ 
      success: true, 
      token,
      message: 'Inicio de sesión exitoso'
    });
  } else {
    res.status(401).json({ 
      success: false, 
      message: 'Credenciales inválidas' 
    });
  }
});

// Generate MIPRES Token
app.post('/api/mipres/token', authenticateToken, async (req, res) => {
  const { nit, token } = req.body;

  if (!nit || !token) {
    return res.status(400).json({
      success: false,
      message: 'NIT y Token Master son requeridos'
    });
  }

  try {
    const url = `${MIPRES_BASE_URL}/api/GenerarToken/${nit}/${token}`;
    const result = await makeApiRequest(url, 'GET');

    res.status(result.status).json({
      success: result.success,
      data: result.data,
      status: result.status
    });
  } catch (error) {
    console.error('Token generation error:', error);
    res.status(500).json({
      success: false,
      message: 'Error del servidor',
      error: error.message
    });
  }
});

// EntregaAmbito endpoint
// EntregaAmbito o Entrega estándar: elige 1 de las dos URLs según tu caso
app.put('/api/mipres/entrega', authenticateToken, async (req, res) => {
  const { mipresToken, ambito, ...entregaData } = req.body;
  const { username } = req.user;

  // Asegura que NoLote siempre exista como string (aunque sea vacío)
  if (entregaData.NoLote === undefined || entregaData.NoLote === null) {
    entregaData.NoLote = "";
  }

  if (!mipresToken || !username) {
    return res.status(400).json({
      success: false,
      message: 'Usuario y Token MIPRES son requeridos'
    });
  }

  // Requeridos con valor (no pueden ir "")
  const requiredNonEmpty = [
    'NoPrescripcion','TipoTec','ConTec','TipoIDPaciente','NoIDPaciente',
    'NoEntrega','CodSerTecEntregado','CantTotEntregada','EntTotal',
    'CausaNoEntrega','FecEntrega'
  ];
  // Requeridos que pueden ir vacíos
  const requiredAllowEmpty = ['NoLote'];

  const missingNonEmpty = requiredNonEmpty.filter(f =>
    entregaData[f] === undefined || entregaData[f] === null || entregaData[f] === ''
  );
  const missingAllowEmpty = requiredAllowEmpty.filter(f =>
    entregaData[f] === undefined || entregaData[f] === null   // "" es válido
  );

  if (missingNonEmpty.length || missingAllowEmpty.length) {
    return res.status(400).json({
      success: false,
      message: `Campos requeridos faltantes: ${[...missingNonEmpty, ...missingAllowEmpty].join(', ')}`
    });
  }

  try {
    const endpoint = ambito ? 'EntregaAmbito' : 'Entrega';
    const url = `${MIPRES_BASE_URL}/api/${endpoint}/${username}/${mipresToken}`;
    const headers = { 'Content-Type': 'application/json', 'Accept': 'application/json' };

    const result = await makeApiRequest(url, 'PUT', entregaData, headers);
    return res.status(result.status).json({
      success: result.success,
      data: result.data,
      status: result.status
    });
  } catch (error) {
    console.error('Entrega error:', error);
    return res.status(500).json({
      success: false,
      message: 'Error  del servidor',
      error: error.message
    });
  }
});


// ReporteEntrega endpoint
app.put('/api/mipres/reporte', authenticateToken, async (req, res) => {
  const { mipresToken, ...reporteData } = req.body;
  const {username} = req.user

  if (!mipresToken) {
    return res.status(400).json({
      success: false,
      message: 'Token generado es requerido'
    });
  }

  // Validate required fields
  const requiredFields = ['ID', 'EstadoEntrega', 'CausaNoEntrega', 'ValorEntregado'];
  const missingFields = requiredFields.filter(field => reporteData[field] === undefined || reporteData[field] === null);
  
  if (missingFields.length > 0) {
    return res.status(400).json({
      success: false,
      message: `Campos requeridos faltantes: ${missingFields.join(', ')}`
    });
  }

  try {
    const url = `${MIPRES_BASE_URL}/api/ReporteEntrega/${username}/${mipresToken}`;
    const headers = {
      'Authorization': `Bearer ${mipresToken}`
    };
    
    const result = await makeApiRequest(url, 'PUT', reporteData, headers);

    res.status(result.status).json({
      success: result.success,
      data: result.data,
      status: result.status
    });
  } catch (error) {
    console.error('ReporteEntrega error:', error);
    res.status(500).json({
      success: false,
      message: 'Error  del servidor',
      error: error.message
    });
  }
});

// Facturacion endpoint
app.put('/api/mipres/facturacion', authenticateToken, async (req, res) => {
  const { mipresToken, ...facturacionData } = req.body;
  const {username} = req.user

  if (!mipresToken) {
    return res.status(400).json({
      success: false,
      message: 'Token generado es requerido'
    });
  }

  // Validate required fields
  const requiredFields = [
    'NoPrescripcion', 'TipoTec', 'ConTec', 'TipoIDPaciente',
    'NoIDPaciente', 'NoEntrega', 'NoSubEntrega', 'NoFactura',
    'NoIDEPS', 'CodEPS', 'CodSerTecAEntregado', 'CantUnMinDis',
    'ValorUnitFacturado', 'ValorTotFacturado', 'CuotaModer', 'Copago'
  ];

  const missingFields = requiredFields.filter(field => 
    facturacionData[field] === undefined || facturacionData[field] === null || facturacionData[field] === ''
  );
  
  if (missingFields.length > 0) {
    return res.status(400).json({
      success: false,
      message: `Campos requeridos faltantes: ${missingFields.join(', ')}`
    });
  }

  try {
    const url = `${MIPRES_FAC_BASE_URL}/api/Facturacion/${username}/${mipresToken}`;
    const headers = {
      'Authorization': `Bearer ${mipresToken}`
    };

    const result = await makeApiRequest(url, 'PUT', facturacionData, headers);

    res.status(result.status).json({
      success: result.success,
      data: result.data,
      status: result.status
    });
  } catch (error) {
    console.error('Facturacion error:', error);
    res.status(500).json({
      success: false,
      message: 'Error interno del servidor',
      error: error.message
    });
  }
});

// Health check endpoint
app.get('/api/health', (req, res) => {
  res.json({ 
    status: 'OK', 
    timestamp: new Date().toISOString(),
    version: '1.0.0'
  });
});

// Error handling middleware
app.use((error, req, res, next) => {
  console.error('Unhandled error:', error);
  res.status(500).json({
    success: false,
    message: 'Error interno del servidor',
    error: process.env.NODE_ENV === 'development' ? error.message : 'Error interno'
  });
});

// 404 handler
app.use('*', (req, res) => {
  res.status(404).json({
    success: false,
    message: 'Endpoint no encontrado'
  });
});

// Start server
app.listen(PORT, () => {
  console.log(`MIPRES Backend Server running on port ${PORT}`);
  console.log(`Health check: http://localhost:${PORT}/api/health`);
});