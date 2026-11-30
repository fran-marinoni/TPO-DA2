/*
 * Esquema inicial de la Biblioteca (MariaDB 11 / MySQL 8).
 *
 * - Prestamos y sanciones: PK UUID + `numero` AUTO_INCREMENT para el codigo
 *   legible (PRE-1009 / SAN-00032). El codigo no se guarda: se arma al leer.
 * - Las reglas que no pueden depender de que el codigo las respete viven en
 *   la base: un prestamo abierto por ejemplar, uno por usuario y titulo,
 *   una sancion por prestamo, y FKs compuestas para que isbn y user_id
 *   copiados no diverjan de su origen.
 * - user_id no tiene FK: los usuarios son de CORE / Backoffice.
 * - IF NOT EXISTS / INSERT IGNORE: si falla a mitad de camino, se puede reintentar.
 */
const TABLA = "ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci";

export const sentencias = [
  `CREATE TABLE IF NOT EXISTS libros (
    isbn VARCHAR(13) PRIMARY KEY,
    titulo VARCHAR(255) NOT NULL,
    autor VARCHAR(255) NOT NULL,
    editorial VARCHAR(255) NOT NULL,
    anio SMALLINT NOT NULL,
    categoria VARCHAR(40) NOT NULL,
    descripcion TEXT NOT NULL,
    activo BOOLEAN NOT NULL DEFAULT TRUE,
    portada_url VARCHAR(500) NULL,
    CONSTRAINT ck_libros_isbn CHECK (isbn REGEXP '^[0-9]{9}[0-9X]$|^[0-9]{13}$')
  ) ${TABLA}`,

  `CREATE TABLE IF NOT EXISTS ejemplares (
    codigo VARCHAR(20) PRIMARY KEY,
    isbn VARCHAR(13) NOT NULL,
    sede VARCHAR(40) NOT NULL,
    estado VARCHAR(20) NOT NULL,
    CONSTRAINT fk_ejemplares_libro FOREIGN KEY (isbn) REFERENCES libros (isbn),
    CONSTRAINT ck_ejemplares_estado CHECK (estado IN ('disponible', 'prestado', 'reservado', 'mantenimiento', 'baja')),
    UNIQUE KEY uq_ejemplares_codigo_isbn (codigo, isbn),
    KEY ix_ejemplares_busqueda (isbn, sede, estado)
  ) ${TABLA}`,

  `CREATE TABLE IF NOT EXISTS prestamos (
    id CHAR(36) PRIMARY KEY,
    numero INT UNSIGNED NOT NULL AUTO_INCREMENT,
    isbn VARCHAR(13) NOT NULL,
    copia VARCHAR(20) NOT NULL,
    user_id VARCHAR(64) NOT NULL,
    sede VARCHAR(40) NOT NULL,
    fecha_prestamo DATE NOT NULL,
    fecha_limite DATE NOT NULL,
    fecha_devolucion DATE NULL,
    renovaciones TINYINT UNSIGNED NOT NULL DEFAULT 0,
    codigo_retiro VARCHAR(20) NOT NULL,
    tiene_reservas BOOLEAN NOT NULL DEFAULT FALSE,
    -- NULL una vez devuelto: el UNIQUE solo alcanza a los prestamos abiertos.
    copia_abierta VARCHAR(20) GENERATED ALWAYS AS (IF(fecha_devolucion IS NULL, copia, NULL)) STORED,
    titulo_abierto VARCHAR(80) GENERATED ALWAYS AS (IF(fecha_devolucion IS NULL, CONCAT(user_id, '|', isbn), NULL)) STORED,
    retiro_abierto VARCHAR(20) GENERATED ALWAYS AS (IF(fecha_devolucion IS NULL, codigo_retiro, NULL)) STORED,
    UNIQUE KEY uq_prestamos_numero (numero),
    UNIQUE KEY uq_prestamos_copia_abierta (copia_abierta),
    UNIQUE KEY uq_prestamos_titulo_abierto (titulo_abierto),
    UNIQUE KEY uq_prestamos_retiro_abierto (retiro_abierto),
    UNIQUE KEY uq_prestamos_id_usuario_isbn (id, user_id, isbn),
    KEY ix_prestamos_usuario (user_id),
    KEY ix_prestamos_abiertos (fecha_devolucion, fecha_limite),
    CONSTRAINT fk_prestamos_ejemplar FOREIGN KEY (copia, isbn) REFERENCES ejemplares (codigo, isbn),
    CONSTRAINT ck_prestamos_fechas CHECK (fecha_limite >= fecha_prestamo),
    CONSTRAINT ck_prestamos_devolucion CHECK (fecha_devolucion IS NULL OR fecha_devolucion >= fecha_prestamo)
  ) ${TABLA} AUTO_INCREMENT=1001`,

  `CREATE TABLE IF NOT EXISTS sanciones (
    id CHAR(36) PRIMARY KEY,
    numero INT UNSIGNED NOT NULL AUTO_INCREMENT,
    loan_id CHAR(36) NOT NULL,
    user_id VARCHAR(64) NOT NULL,
    isbn VARCHAR(13) NOT NULL,
    monto DECIMAL(10,2) NOT NULL,
    dias_atraso INT NOT NULL,
    fecha_limite_original DATE NOT NULL,
    fecha_deteccion DATE NOT NULL,
    fecha_cobro DATE NULL,
    estado VARCHAR(20) NOT NULL,
    UNIQUE KEY uq_sanciones_numero (numero),
    UNIQUE KEY uq_sanciones_prestamo (loan_id),
    KEY ix_sanciones_usuario (user_id, estado),
    CONSTRAINT fk_sanciones_prestamo FOREIGN KEY (loan_id, user_id, isbn) REFERENCES prestamos (id, user_id, isbn),
    CONSTRAINT ck_sanciones_monto CHECK (monto >= 0),
    CONSTRAINT ck_sanciones_atraso CHECK (dias_atraso > 0),
    CONSTRAINT ck_sanciones_estado CHECK (estado IN ('pendiente', 'cobrada')),
    CONSTRAINT ck_sanciones_cobro CHECK ((estado = 'cobrada') = (fecha_cobro IS NOT NULL))
  ) ${TABLA}`,

  `CREATE TABLE IF NOT EXISTS notificaciones (
    id CHAR(36) PRIMARY KEY,
    user_id VARCHAR(64) NOT NULL,
    tipo VARCHAR(20) NOT NULL,
    titulo VARCHAR(255) NOT NULL,
    cuerpo TEXT NOT NULL,
    fecha DATE NOT NULL,
    leida BOOLEAN NOT NULL DEFAULT FALSE,
    -- Desempata el orden dentro del mismo dia.
    creada_en TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    KEY ix_notificaciones_usuario (user_id, fecha, creada_en),
    CONSTRAINT ck_notificaciones_tipo CHECK (tipo IN ('sancion', 'vencimiento', 'comprobante'))
  ) ${TABLA}`,

  `CREATE TABLE IF NOT EXISTS actividad (
    id CHAR(36) PRIMARY KEY,
    tipo VARCHAR(20) NOT NULL,
    texto VARCHAR(500) NOT NULL,
    fecha_hora DATETIME NOT NULL,
    creada_en TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    KEY ix_actividad_fecha (fecha_hora, creada_en),
    CONSTRAINT ck_actividad_tipo CHECK (tipo IN ('devolucion', 'prestamo', 'sancion', 'alta_ejemplar'))
  ) ${TABLA}`,

  `CREATE TABLE IF NOT EXISTS tarifas (
    vigente_desde DATE PRIMARY KEY,
    monto DECIMAL(10,2) NOT NULL,
    CONSTRAINT ck_tarifas_monto CHECK (monto >= 0)
  ) ${TABLA}`,

  `CREATE TABLE IF NOT EXISTS ubicaciones (
    location_id VARCHAR(40) PRIMARY KEY,
    site_id VARCHAR(40) NOT NULL,
    name VARCHAR(255) NOT NULL,
    capacity INT NOT NULL,
    status VARCHAR(20) NOT NULL,
    CONSTRAINT ck_ubicaciones_capacidad CHECK (capacity >= 0)
  ) ${TABLA}`,

  // Ultimo numero usado para los codigos de inventario BA-xxx.
  `CREATE TABLE IF NOT EXISTS secuencias (
    nombre VARCHAR(20) PRIMARY KEY,
    valor INT UNSIGNED NOT NULL
  ) ${TABLA}`,
  `INSERT IGNORE INTO secuencias (nombre, valor) VALUES ('ejemplar', 0)`,
];
