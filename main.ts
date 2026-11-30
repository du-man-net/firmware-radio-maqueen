// Firmware à flasher sur la micro:bit embarquée dans le Maqueen V5.
// Protocole commun : commande:valeur (chaînes courtes, sans espace).
// Les capteurs sont diffusés continuellement sous la forme L:valeur, U:cm,
// A0/A1/A2:valeur, QL/QR:valeur et B:pourcentage.

const I2C = 0x10
const M0 = 0, M1 = 2, SERVO1 = 20, SERVO2 = 21
const BLACK_STATE = 29, ADC_L = 30, ADC_M = 32, ADC_R = 34
const LIGHT_L = 41, LIGHT_R = 43, BATTERY_SET = 45, BATTERY = 46
const VERSION_LEN = 50, VERSION_DATA = 51
const LINE_WALKING = 71, LINE_SPEED = 72
const RGB_L = 11, RGB_R = 12, RGB_BLINK_N_L = 13, RGB_BLINK_G_L = 14
const RGB_BLINK_N_R = 15, RGB_BLINK_G_R = 16, RGB_FADE_L = 17, RGB_FADE_R = 18

// Seul bloc MakeCode exposé par le projet du firmware.
//% color=#8BC34A block="Initialisation radio"
namespace MaqueenRadioInit {
    //% blockId=maqueen_radio_firmware_channel
    //% block="initialiser la radio du firmware sur le canal|%channel"
    //% channel.min=0 channel.max=255 channel.defl=23
    //% weight=100
    export function setChannel(channel: number = 23): void {
        radio.setGroup(Math.constrain(channel, 0, 255))
    }
}

MaqueenRadioInit.setChannel(23)
radio.setTransmitPower(6)
radio.setFrequencyBand(7)

// Petit écran d'accueil au démarrage du firmware.
basic.showLeds(`
    . # # # .
    # . # . #
    # # # # #
    # . # . #
    # . . . #
`)
basic.clearScreen()

function write(reg: number, value: number) {
    let b = pins.createBuffer(2); b[0] = reg; b[1] = value
    pins.i2cWriteBuffer(I2C, b)
}
function read16(reg: number): number {
    pins.i2cWriteNumber(I2C, reg, NumberFormat.UInt8BE)
    let b = pins.i2cReadBuffer(I2C, 2, false)
    return (b[0] << 8) | b[1]
}
function readLineState(): number {
    pins.i2cWriteNumber(I2C, BLACK_STATE, NumberFormat.UInt8BE)
    return pins.i2cReadNumber(I2C, NumberFormat.UInt8BE, false)
}
function readUltrasonic(): number {
    pins.digitalWritePin(DigitalPin.P1, 1); basic.pause(1); pins.digitalWritePin(DigitalPin.P1, 0)
    let high = pins.digitalReadPin(DigitalPin.P2) == 0
    pins.digitalWritePin(DigitalPin.P1, high ? 0 : 1)
    pins.digitalWritePin(DigitalPin.P1, high ? 1 : 0)
    basic.pause(20); pins.digitalWritePin(DigitalPin.P1, 0)
    let pulse = pins.pulseIn(DigitalPin.P2, high ? PulseValue.High : PulseValue.Low, 29000)
    if (pulse == 0) return 500
    return Math.round(pulse / 59)
}
function sendSensor(order: string, value: number) {
    radio.sendString(order + ":" + Math.round(value))
}

let motionEndAt = 0
let motionIsTimed = false
let ultrasonicOperator = 0 // 0 désactivé, 1 <, 2 >, 3 =
let ultrasonicThreshold = 0
let lastUltrasonicCompare = -1
let ultrasonicStopEnabled = false
let safetyTelemetryCounter = 0
let ultrasonicFeedbackCounter = 0
function setMotor(motor: number, direction: number, speed: number) {
    let b = pins.createBuffer(3); b[0] = motor; b[1] = direction; b[2] = speed
    pins.i2cWriteBuffer(I2C, b)
}
function commandMotor(motor: number, direction: number, speed: number) {
    setMotor(motor, direction, speed)
}
function applyMotion(action: number, speed: number) {
    speed = Math.constrain(speed, 0, 255)
    if (action == 0) { // avancer
        commandMotor(M0, 0, speed); commandMotor(M1, 0, speed)
    } else if (action == 1) { // reculer
        commandMotor(M0, 1, speed); commandMotor(M1, 1, speed)
    } else if (action == 2) { // tourner à droite
        commandMotor(M0, 0, speed); commandMotor(M1, 1, speed)
    } else if (action == 3) { // tourner à gauche
        commandMotor(M0, 1, speed); commandMotor(M1, 0, speed)
    } else {
        setMotor(M0, 0, 0); setMotor(M1, 0, 0)
    }
}
function checkUltrasonicCondition() {
    sensorValues[6] = readUltrasonic()
    if (ultrasonicOperator > 0) {
        let result = ultrasonicOperator == 1 ? sensorValues[6] < ultrasonicThreshold :
            ultrasonicOperator == 2 ? sensorValues[6] > ultrasonicThreshold : sensorValues[6] == ultrasonicThreshold
        let compareValue = result ? 1 : 0
        ultrasonicFeedbackCounter++
        // Répétition périodique pour récupérer un état radio perdu, sans
        // saturer le canal en envoyant le booléen à chaque mesure.
        if (compareValue != lastUltrasonicCompare || ultrasonicFeedbackCounter % 4 == 0)
            sendSensor("UC", compareValue)
        lastUltrasonicCompare = compareValue
        // Arrêt sur obstacle local : pas d'aller-retour radio pour le freinage.
        if (result && ultrasonicStopEnabled) {
            applyMotion(4, 0)
            motionIsTimed = false
        }
    }
}

function handleCommand(message: string) {
    let split = message.indexOf(":")
    if (split < 1) return
    let order = message.substr(0, split)
    let payload = message.substr(split + 1)
    if (order == "MV") {
        let comma = payload.indexOf(",")
        if (comma < 0) return
        let action = parseInt(payload.substr(0, comma))
        let secondComma = payload.indexOf(",", comma + 1)
        if (secondComma < 0) return
        let speed = Math.constrain(parseInt(payload.substr(comma + 1, secondComma - comma - 1)), 0, 255)
        let duration = Math.max(0, parseInt(payload.substr(secondComma + 1)))
        applyMotion(action, speed)
        motionIsTimed = duration > 0
        motionEndAt = input.runningTime() + duration
        return
    }
    if (order == "US") {
        let comma = payload.indexOf(",")
        if (comma < 0) return
        let secondComma = payload.indexOf(",", comma + 1)
        ultrasonicOperator = Math.constrain(parseInt(payload.substr(0, comma)), 0, 3)
        ultrasonicThreshold = Math.constrain(parseInt(payload.substr(comma + 1, secondComma < 0 ? payload.length - comma - 1 : secondComma - comma - 1)), 0, 500)
        ultrasonicStopEnabled = secondComma >= 0 && parseInt(payload.substr(secondComma + 1)) == 1
        lastUltrasonicCompare = -1
        radio.sendString("UA:" + ultrasonicOperator + "," + ultrasonicThreshold + "," + (ultrasonicStopEnabled ? 1 : 0))
        return
    }
    let value = parseInt(payload)
    if (isNaN(value)) return
    // Motors: M0/M1:direction,speed; direction 0 forward, 1 reverse.
    if (order == "M0" || order == "M1" || order == "MA") {
        // Une commande moteur manuelle remplace aussi une action temporisée précédente.
        motionIsTimed = false
        let comma = message.indexOf(",", split + 1)
        if (comma < 0) return
        let direction = parseInt(message.substr(split + 1, comma - split - 1))
        let speed = Math.constrain(parseInt(message.substr(comma + 1)), 0, 255)
        direction = direction == 1 ? 1 : 0
        if (speed == 0 && order == "MA") { setMotor(M0, 0, 0); setMotor(M1, 0, 0) }
        else if (speed == 0) setMotor(order == "M0" ? M0 : M1, 0, 0)
        else if (order == "MA") { commandMotor(M0, direction, speed); commandMotor(M1, direction, speed) }
        else commandMotor(order == "M0" ? M0 : M1, direction, speed)
    } else if (order == "S1" || order == "S2") write(order == "S1" ? SERVO1 : SERVO2, Math.constrain(value, 0, 180))
    else if (order == "PAT") write(LINE_WALKING, value ? 1 : 0)
    else if (order == "PS") write(LINE_SPEED, Math.constrain(value, 1, 3))
    else if (order == "CL" || order == "CR") write(order == "CL" ? RGB_L : RGB_R, Math.constrain(value, 1, 8))
    else if (order == "BL" || order == "BR") write(order == "BL" ? RGB_BLINK_N_L : RGB_BLINK_N_R, Math.constrain(value, 0, 255))
    else if (order == "GL" || order == "GR") write(order == "GL" ? RGB_BLINK_G_L : RGB_BLINK_G_R, Math.constrain(value, 1, 5))
    else if (order == "FL" || order == "FR") write(order == "FL" ? RGB_FADE_L : RGB_FADE_R, Math.constrain(value, 1, 5))
    else if (order == "BT") { write(BATTERY_SET, value); basic.pause(50); sendSensor("B", readBattery()) }
    else if (order == "R?" ) sendSensor("R", readLineState())
    else if (order == "U?") sendSensor("U", readUltrasonic())
    else if (order == "A0?") sendSensor("A0", read16(ADC_L))
    else if (order == "A1?") sendSensor("A1", read16(ADC_M))
    else if (order == "A2?") sendSensor("A2", read16(ADC_R))
    else if (order == "QL?") sendSensor("QL", read16(LIGHT_L))
    else if (order == "QR?") sendSensor("QR", read16(LIGHT_R))
    else if (order == "B?") sendSensor("B", readBattery())
    else if (order == "V?") {
        pins.i2cWriteNumber(I2C, VERSION_LEN, NumberFormat.UInt8BE)
        let n = pins.i2cReadNumber(I2C, NumberFormat.UInt8BE, false)
        pins.i2cWriteNumber(I2C, VERSION_DATA, NumberFormat.UInt8BE)
        let b = pins.i2cReadBuffer(I2C, n, false), v = ""
        for (let i = 0; i < n; i++) v += String.fromCharCode(b[i])
        // Version is split into short radio strings: V0:... then V1:...
        for (let p = 0; p < v.length; p += 14) radio.sendString("V:" + v.substr(p, 14))
    }
}
function readBattery(): number {
    pins.i2cWriteNumber(I2C, BATTERY, NumberFormat.UInt8BE)
    let n = pins.i2cReadBuffer(I2C, 1, false)[0]
    return Math.min(n, 100)
}

// Les événements radio se contentent d'empiler les commandes. La boucle principale
// les dépile une par une, ce qui évite de bloquer la réception pendant une mesure.
let commandQueue: string[] = []
radio.onReceivedString(function (message: string) {
    // Limite de sécurité pour ne pas saturer la mémoire si l'émetteur envoie en rafale.
    // Une nouvelle consigne composée remplace les mouvements en attente, pour
    // qu'une ancienne action ne retarde pas la consigne actuelle du conducteur.
    if (message.substr(0, 3) == "MV:" || message.substr(0, 3) == "MA:" ||
        message.substr(0, 3) == "M0:" || message.substr(0, 3) == "M1:") {
        commandQueue = []
        // Les commandes moteurs sont courtes à appliquer : les exécuter ici
        // réduit la latence et fait passer la consigne récente avant l'ancienne file.
        handleCommand(message)
    } else if (commandQueue.length < 32) commandQueue.push(message)
})

// Initialisation du contrôleur V5, puis activité radio permanente.
// La bibliothèque DFRobot initialise la carte en configurant le type de pile.
write(BATTERY_SET, 1)
basic.pause(100)
// La boucle d'émission laisse l'événement radio traiter les commandes dès réception.
let telemetryIndex = 0
let nextTelemetryAt = 0
let sensorValues = [0, 0, 0, 0, 0, 0, 500]
basic.forever(function () {
    // Priorité aux ordres de conduite. Un ordre est exécuté par tour, puis on
    // rend immédiatement la main à la boucle événementielle de la radio.
    if (commandQueue.length > 0) {
        handleCommand(commandQueue.shift())
        basic.pause(8)
    } else if (input.runningTime() >= nextTelemetryAt) {
        // Un seul paquet par créneau : cela laisse un intervalle d'écoute au
        // récepteur et évite les rafales qui se chevauchent avec les commandes.
        if (ultrasonicOperator > 0) {
            // Dès qu'une comparaison est configurée, le sonar est contrôlé à
            // chaque créneau. Les autres mesures sont entrelacées.
            checkUltrasonicCondition()
            safetyTelemetryCounter++
            if (safetyTelemetryCounter % 2 == 0) sendSensor("U", sensorValues[6])
            switch (telemetryIndex) {
                case 0: sensorValues[0] = readLineState(); sendSensor("L", sensorValues[0]); break
                case 1: sensorValues[1] = read16(ADC_L); sendSensor("A0", sensorValues[1]); break
                case 2: sensorValues[2] = read16(ADC_M); sendSensor("A1", sensorValues[2]); break
                case 3: sensorValues[3] = read16(ADC_R); sendSensor("A2", sensorValues[3]); break
                case 4: sensorValues[4] = read16(LIGHT_L); sendSensor("QL", sensorValues[4]); break
                default: sensorValues[5] = read16(LIGHT_R); sendSensor("QR", sensorValues[5]); break
            }
            telemetryIndex = (telemetryIndex + 1) % 6
        } else {
            switch (telemetryIndex) {
                case 0: sensorValues[0] = readLineState(); sendSensor("L", sensorValues[0]); break
                case 1: sensorValues[1] = read16(ADC_L); sendSensor("A0", sensorValues[1]); break
                case 2: sensorValues[2] = read16(ADC_M); sendSensor("A1", sensorValues[2]); break
                case 3: sensorValues[3] = read16(ADC_R); sendSensor("A2", sensorValues[3]); break
                case 4: sensorValues[4] = read16(LIGHT_L); sendSensor("QL", sensorValues[4]); break
                case 5: sensorValues[5] = read16(LIGHT_R); sendSensor("QR", sensorValues[5]); break
                default:
                    checkUltrasonicCondition()
                    sendSensor("U", sensorValues[6])
                    break
            }
            telemetryIndex = (telemetryIndex + 1) % 7
        }
        // 25 ms d'intervalle entre les paquets. Un cycle complet des sept
        // mesures prend environ 175 ms, hors temps de lecture ultrasonore.
        nextTelemetryAt = input.runningTime() + 25
    } else {
        basic.pause(5)
    }
    if (motionIsTimed && input.runningTime() >= motionEndAt) {
        applyMotion(4, 0)
        motionIsTimed = false
    }
})
