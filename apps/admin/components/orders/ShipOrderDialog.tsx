'use client'

import { useEffect, useMemo, useRef, useState } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { ChevronDown, Loader2, Package, Printer, ScanSearch, Truck, Zap } from 'lucide-react'
import { Button } from '@/components/ui/button'
import {
    Dialog,
    DialogContent,
    DialogDescription,
    DialogFooter,
    DialogHeader,
    DialogTitle,
} from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { useT } from 'shared/src/i18n/react'
import { shipFormApi, unwrapApiResponse } from '@/lib/api'
import { useFulfillOrder } from '@/lib/hooks/use-api'
import { openPickupLabelPrintWindow, openWaybillPrintWindow } from '@/lib/waybill-print'
import { readShippingPrefs, saveShippingPrefs } from '@/lib/shipping-prefs'
import type { ShipFormCarrier, ShipFormOptions, WaybillPrintMode } from '@/lib/types'
import { toast } from 'sonner'

interface ShipOrderDialogProps {
    order: any
    open: boolean
    onOpenChange: (open: boolean) => void
    onSuccess?: () => void
}

interface ResolvedCarrier {
    code: string
    name: string
}

// A BOSS eSIM order is issued upstream; it takes a note and nothing else.
function isEsimOrder(order: any): boolean {
    return Array.isArray(order?.items) && order.items.some((item: any) => typeof item?.productId === 'string' && item.productId.startsWith('boss-'))
}

function isUnpaidOrder(order: any): boolean {
    const payment = String(order?.paymentStatus ?? '').toUpperCase()
    return payment !== 'PAID' && payment !== 'PARTIALLY_REFUNDED'
}

function carrierDisplayName(entry: { name: string; nameZh: string }): string {
    return entry.nameZh && entry.nameZh !== entry.name ? `${entry.name} / ${entry.nameZh}` : entry.name
}

/**
 * Resolve a typed/picked carrier label against the plugin carrier
 * catalog so the ship payload can carry a structured carrierCode.
 */
function resolveCarrierLabel(label: string, carriers: ShipFormCarrier[]): ResolvedCarrier | null {
    const normalized = label.trim().toLowerCase()
    if (!normalized) return null
    const match = carriers.find((entry) => (
        entry.code.toLowerCase() === normalized
        || entry.name.toLowerCase() === normalized
        || entry.nameZh === label.trim()
        || (entry.aliases ?? []).some((alias) => alias.toLowerCase() === normalized)
    ))
    return match ? { code: match.code, name: match.name } : null
}

function formatRecipientAddress(order: any): { name: string; mobile: string; printAddr: string } {
    const addr = order?.shippingAddress
    if (!addr || typeof addr !== 'object') return { name: '', mobile: '', printAddr: '' }
    const str = (v: unknown) => (typeof v === 'string' && v.trim() ? v.trim() : '')
    const name = str(addr.recipientName) || str(addr.name) || str(addr.fullName) || [str(addr.firstName), str(addr.lastName)].filter(Boolean).join(' ')
    const mobile = str(addr.mobile) || str(addr.phone) || str(addr.tel)
    const parts = [
        str(addr.state) || str(addr.province),
        str(addr.city),
        str(addr.district),
        str(addr.line1) || str(addr.street) || str(addr.address1),
        str(addr.line2) || str(addr.address2),
    ].filter(Boolean)
    const country = str(addr.country)
    if (country && !['CN', 'CHINA', '中国'].includes(country.toUpperCase())) parts.unshift(country)
    const hasCjk = parts.some((part) => /[\u4e00-\u9fff]/.test(part))
    return { name, mobile, printAddr: parts.join(hasCjk ? '' : ', ') }
}

function defaultCargoFromOrder(order: any, fallback?: string | null): string {
    const items = Array.isArray(order?.items) ? order.items : []
    const summary = items
        .map((item: any) => {
            const name = typeof item?.productName === 'string' ? item.productName.trim() : ''
            const qty = typeof item?.quantity === 'number' && item.quantity > 1 ? `×${item.quantity}` : ''
            return name ? `${name}${qty}` : ''
        })
        .filter(Boolean)
        .join('、')
        .slice(0, 64)
    return summary || fallback || ''
}

export function ShipOrderDialog({ order, open, onOpenChange, onSuccess }: ShipOrderDialogProps) {
    const t = useT()
    const queryClient = useQueryClient()
    const fulfillOrderMutation = useFulfillOrder()
    const [mode, setMode] = useState<'manual' | 'cloud-print' | 'pickup'>('manual')
    const [carrier, setCarrier] = useState('')
    const [trackingNumber, setTrackingNumber] = useState('')
    const [note, setNote] = useState('')
    const [shipForm, setShipForm] = useState<ShipFormOptions | null>(null)
    const [pickerOpen, setPickerOpen] = useState(false)
    const [selected, setSelected] = useState<ResolvedCarrier | null>(null)
    const [detected, setDetected] = useState<ResolvedCarrier | null>(null)
    const [cloudCarrierCode, setCloudCarrierCode] = useState('')
    const [cloudPrintMode, setCloudPrintMode] = useState<WaybillPrintMode>('browser')
    const [cloudSiid, setCloudSiid] = useState('')
    const [cloudKuaiMaiSn, setCloudKuaiMaiSn] = useState('')
    const [cloudRecName, setCloudRecName] = useState('')
    const [cloudRecMobile, setCloudRecMobile] = useState('')
    const [cloudRecAddr, setCloudRecAddr] = useState('')
    const [cloudCargo, setCloudCargo] = useState('')
    const [cloudCount, setCloudCount] = useState('1')
    const [pickupPayMode, setPickupPayMode] = useState<'online' | 'offline'>('offline')
    const [pickupPrintMode, setPickupPrintMode] = useState<'kuaimai' | 'browser' | 'none'>('kuaimai')
    const [pickupWeightKg, setPickupWeightKg] = useState('1')
    const [pickupPlatform, setPickupPlatform] = useState<'kuaidi100' | 'yunyang'>('kuaidi100')
    const [pickupChannelId, setPickupChannelId] = useState('')
    const [warehouses, setWarehouses] = useState<Array<{ id: string; label: string; name: string; mobile: string; address: string }>>([])
    const [selectedWarehouseId, setSelectedWarehouseId] = useState('default')
    const selectedWarehouse = useMemo(
        () => warehouses.find((w) => w.id === selectedWarehouseId) ?? null,
        [warehouses, selectedWarehouseId],
    )
    const [pickupQuotes, setPickupQuotes] = useState<Array<{
        carrierCode: string
        carrierName: string
        available: boolean
        price: number | null
        channelId?: string | null
        serviceType?: string | null
        error?: string | null
    }>>([])
    const [pickupQuotesLoading, setPickupQuotesLoading] = useState(false)
    const [cloudPrinting, setCloudPrinting] = useState(false)
    const detectTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
    // Once the operator types or picks a carrier deliberately, tracking
    // auto-detection no longer overwrites their choice.
    const carrierTouched = useRef(false)
    const esim = isEsimOrder(order)
    const unpaid = isUnpaidOrder(order)

    const getText = (key: string, fallback: string): string => {
        if (!t) return fallback
        const translated = t(key)
        return translated === key ? fallback : translated
    }

    // The common notes a hand-issued order gets, in the order they are offered. A key that a
    // dictionary has not translated yet is left out rather than shown as its key.
    const notePresets = Array.from({ length: 5 }, (_, index) => {
        const key = `merchant.orders.ship.notePresets${esim ? 'Esim' : 'Shipping'}${index + 1}`
        const text = getText(key, '')
        return text ? { key, text } : null
    }).filter((entry): entry is { key: string; text: string } => entry !== null)

    // The carrier picker and auto-detection live in the official shipping
    // plugin; without it the dialog keeps the plain free-text form.
    useEffect(() => {
        if (!open) {
            setShipForm(null)
            setPickerOpen(false)
            setDetected(null)
            setSelected(null)
            setNote('')
            setMode('manual')
            setPickupQuotes([])
            setPickupChannelId('')
            setCloudPrinting(false)
            carrierTouched.current = false
            return
        }
        const rec = formatRecipientAddress(order)
        setCloudRecName(rec.name)
        setCloudRecMobile(rec.mobile)
        setCloudRecAddr(rec.printAddr)
        setCloudCargo(defaultCargoFromOrder(order))
        setCloudCount('1')
        setPickupWeightKg('1')
        setSelectedWarehouseId('default')
        try {
            const rawWh = window.localStorage.getItem('jiffoo_shipping_warehouses_v1')
            if (rawWh) {
                const parsedWh = JSON.parse(rawWh)
                if (Array.isArray(parsedWh)) setWarehouses(parsedWh)
            }
        } catch {
            // ignore storage errors
        }
        let active = true
        shipFormApi.getShipForm()
            .then((response) => {
                const form = (response as any)?.data ?? null
                if (active && form?.available && Array.isArray(form.carriers) && form.carriers.length > 0) {
                    const typed = form as ShipFormOptions
                    setShipForm(typed)
                    const cp = typed.cloudPrint
                    if (cp?.enabled) {
                        const savedPrefs = readShippingPrefs()
                        const kdCarriers = typed.carriers.filter((c) => Boolean(c.kuaidi100Code))
                        const validSavedCarrier = savedPrefs.carrierCode && (kdCarriers.length > 0 ? kdCarriers : typed.carriers).some((c) => c.code === savedPrefs.carrierCode)
                            ? savedPrefs.carrierCode
                            : null
                        setCloudCarrierCode(validSavedCarrier || cp.defaultCarrierCode || kdCarriers[0]?.code || 'sf')
                        setCloudSiid(cp.printerSiid || '')
                        setCloudKuaiMaiSn(cp.kuaimai?.deviceSn || '')
                        setCloudPrintMode(cp.defaultMode || 'browser')
                        if (cp.pickup) {
                            setPickupPayMode(savedPrefs.payMode || cp.pickup.defaultPayMode || 'offline')
                            setPickupPrintMode(savedPrefs.printMode || (cp.pickup.kuaimaiReady ? 'kuaimai' : 'browser'))
                            const resolvedPlatform = savedPrefs.platform === 'yunyang' && cp.pickup.yunyangReady
                                ? 'yunyang'
                                : savedPrefs.platform === 'kuaidi100'
                                    ? 'kuaidi100'
                                    : (cp.pickup.defaultPlatform === 'yunyang' ? 'yunyang' : 'kuaidi100')
                            setPickupPlatform(resolvedPlatform)
                        }
                        if (!defaultCargoFromOrder(order) && cp.defaultCargo) {
                            setCloudCargo(cp.defaultCargo)
                        }
                        if (!esim) {
                            if (cp.ready) {
                                setMode('cloud-print')
                            } else if (cp.pickup?.ready) {
                                setMode('pickup')
                            }
                        }
                    }
                }
            })
            .catch(() => undefined)
        return () => {
            active = false
        }
    }, [open, order, esim])

    // Auto-detect the carrier whenever the tracking number stabilizes.
    useEffect(() => {
        if (!shipForm) return
        if (detectTimer.current) clearTimeout(detectTimer.current)
        if (!trackingNumber.trim()) {
            setDetected(null)
            return
        }
        detectTimer.current = setTimeout(() => {
            shipFormApi.detectCarrier(trackingNumber)
                .then((response) => {
                    const top = (response as any)?.data?.candidates?.[0]
                    if (!top?.code) return
                    const next = { code: top.code as string, name: carrierDisplayName(top) }
                    setDetected(next)
                    setSelected(next)
                    if (!carrierTouched.current) setCarrier(next.name)
                })
                .catch(() => undefined)
        }, 400)
        return () => {
            if (detectTimer.current) clearTimeout(detectTimer.current)
        }
    }, [trackingNumber, shipForm])

    const carrierCatalog = useMemo(() => shipForm?.carriers ?? [], [shipForm])
    const filteredCarriers = useMemo(() => {
        const query = carrier.trim().toLowerCase()
        if (!query) return carrierCatalog
        return carrierCatalog.filter((entry) => (
            entry.name.toLowerCase().includes(query)
            || entry.nameZh.includes(carrier.trim())
            || (entry.aliases ?? []).some((alias) => alias.toLowerCase().includes(query))
        ))
    }, [carrierCatalog, carrier])

    // The selected code stays authoritative while the text still shows the
    // picked/detected label; once the operator edits the text it must be
    // re-resolved from what they typed.
    const resolvedCarrier = useMemo(() => {
        if (selected && carrier.trim() === selected.name) return selected
        return resolveCarrierLabel(carrier, carrierCatalog)
    }, [selected, carrier, carrierCatalog])
    const selectedTemplate = carrierCatalog.find((entry) => entry.code === resolvedCarrier?.code)?.trackingUrlTemplate ?? null

    const pickCarrier = (entry: ShipFormCarrier) => {
        const next = { code: entry.code, name: carrierDisplayName(entry) }
        setCarrier(next.name)
        setSelected(next)
        setDetected(null)
        carrierTouched.current = true
        setPickerOpen(false)
    }

    const cloudPrint = shipForm?.cloudPrint ?? null
    const cloudCarriers = useMemo(
        () => carrierCatalog.filter((entry) => Boolean(entry.kuaidi100Code)),
        [carrierCatalog]
    )
    const isCloudPrintMode = !esim && Boolean(cloudPrint?.enabled) && mode === 'cloud-print'
    const isPickupMode = !esim && Boolean(cloudPrint?.enabled) && mode === 'pickup'
    const pickupReadiness = useMemo(() => {
        if (!cloudPrint?.pickup) {
            return { ready: false, missingFields: cloudPrint?.missingFields ?? [] }
        }
        return cloudPrint.pickup
    }, [cloudPrint])
    const activeChannelReadiness = useMemo(() => {
        if (!cloudPrint) return { ready: false, missingFields: [] as string[] }
        if (cloudPrintMode === 'kuaimai') {
            return cloudPrint.kuaimai ?? { ready: false, missingFields: cloudPrint.missingFields }
        }
        if (cloudPrintMode === 'kuaidi100_cloud') {
            return cloudPrint.kuaidi100Cloud ?? { ready: cloudPrint.ready, missingFields: cloudPrint.missingFields }
        }
        return cloudPrint.browser ?? { ready: cloudPrint.ready, missingFields: cloudPrint.missingFields }
    }, [cloudPrint, cloudPrintMode])
    const submitting = fulfillOrderMutation.isPending || cloudPrinting

    const handleCloudPrintShip = async () => {
        if (!cloudCarrierCode || !cloudRecName.trim() || !cloudRecMobile.trim() || !cloudRecAddr.trim()) {
            toast.error(getText('merchant.orders.ship.cloudPrintErrorMissing', 'Please check carrier, recipient name, phone, and address before printing'))
            return
        }
        setCloudPrinting(true)
        try {
            const parsedCount = Number.parseInt(cloudCount, 10)
            const response = await shipFormApi.cloudPrintOrder(order.id, {
                printMode: cloudPrintMode,
                carrierCode: cloudCarrierCode,
                ...(cloudPrintMode === 'kuaidi100_cloud' && cloudSiid.trim() ? { siid: cloudSiid.trim() } : {}),
                ...(cloudPrintMode === 'kuaimai' && cloudKuaiMaiSn.trim() ? { kuaimaiSn: cloudKuaiMaiSn.trim() } : {}),
                ...(cloudCargo.trim() ? { cargo: cloudCargo.trim() } : {}),
                count: Number.isInteger(parsedCount) && parsedCount >= 1 ? parsedCount : 1,
                ...(note.trim() ? { remark: note.trim(), note: note.trim() } : {}),
                autoShip: true,
                recMan: {
                    name: cloudRecName.trim(),
                    mobile: cloudRecMobile.trim(),
                    printAddr: cloudRecAddr.trim(),
                },
                ...(selectedWarehouse ? {
                    sendMan: {
                        name: selectedWarehouse.name,
                        mobile: selectedWarehouse.mobile,
                        printAddr: selectedWarehouse.address,
                    },
                } : {}),
            })
            const data = unwrapApiResponse(response) as any
            const tracking = data?.trackingNumber || data?.taskId || 'OK'
            const images: string[] = Array.isArray(data?.labelImages) ? data.labelImages : []
            const labelUrl: string | null = typeof data?.labelUrl === 'string' ? data.labelUrl : null
            const printOpts = {
                widthMm: data?.labelWidthMm || cloudPrint?.kuaimai?.labelWidthMm || 76,
                heightMm: data?.labelHeightMm || cloudPrint?.kuaimai?.labelHeightMm || 130,
                title: `${order.orderNumber || order.id} - ${tracking}`,
            }

            if (cloudPrintMode === 'browser') {
                const opened = openWaybillPrintWindow(images, labelUrl, printOpts)
                toast.success(
                    (opened
                        ? getText('merchant.orders.ship.cloudPrintSuccess', 'Label sent to printer ({tracking})')
                        : getText('merchant.orders.ship.browserPopupBlocked', 'Waybill created ({tracking}). Allow pop-ups or open Order Detail to print the waybill.'))
                        .replace('{tracking}', tracking)
                )
            } else if (cloudPrintMode === 'kuaimai' && data?.kuaimaiError) {
                openWaybillPrintWindow(images, labelUrl, printOpts)
                toast.warning(
                    getText('merchant.orders.ship.kuaimaiFallbackToast', 'Waybill created ({tracking}), but KuaiMai push failed: {error}. Opened browser print preview.')
                        .replace('{tracking}', tracking)
                        .replace('{error}', String(data.kuaimaiError))
                )
            } else {
                toast.success(
                    getText('merchant.orders.ship.cloudPrintSuccess', 'Label sent to printer ({tracking})')
                        .replace('{tracking}', tracking)
                )
            }
            await Promise.all([
                queryClient.invalidateQueries({ queryKey: ['orders'] }),
                queryClient.invalidateQueries({ queryKey: ['order', order.id] }),
            ])
            onOpenChange(false)
            if (onSuccess) onSuccess()
        } catch (error: any) {
            const msg = error?.response?.data?.error?.message || error?.message || 'Cloud print failed'
            toast.error(msg)
        } finally {
            setCloudPrinting(false)
        }
    }

    const fetchPickupQuotes = async (platformOverride?: 'kuaidi100' | 'yunyang') => {
        const targetPlatform = platformOverride ?? pickupPlatform
        if (!cloudRecAddr.trim()) {
            toast.error('请先填写收件人详细地址再查报价')
            return
        }
        setPickupQuotesLoading(true)
        try {
            const parsedWeight = Number.parseFloat(pickupWeightKg)
            const res = await shipFormApi.queryPickupQuotes({
                recAddr: cloudRecAddr.trim(),
                recName: cloudRecName.trim() || undefined,
                recMobile: cloudRecMobile.trim() || undefined,
                weight: Number.isFinite(parsedWeight) && parsedWeight > 0 ? parsedWeight : 1,
                platform: targetPlatform,
            })
            const data = unwrapApiResponse(res) as any
            const quotes = Array.isArray(data?.quotes) ? data.quotes : []
            setPickupQuotes(quotes)
            if (quotes.length === 0) {
                toast.info('当前通道暂未返回可用报价')
            }
        } catch (error: any) {
            toast.error(error?.response?.data?.error?.message || error?.message || '查询各家报价失败')
        } finally {
            setPickupQuotesLoading(false)
        }
    }

    const handlePickupPrintShip = async () => {
        if (!cloudCarrierCode || !cloudRecName.trim() || !cloudRecMobile.trim() || !cloudRecAddr.trim()) {
            toast.error(getText('merchant.orders.ship.cloudPrintErrorMissing', 'Please check carrier, recipient name, phone, and address before printing'))
            return
        }
        setCloudPrinting(true)
        try {
            const parsedWeight = Number.parseFloat(pickupWeightKg)
            const response = await shipFormApi.pickupPrintOrder(order.id, {
                platform: pickupPlatform,
                ...(pickupPlatform === 'yunyang' && pickupChannelId ? { channelId: pickupChannelId } : {}),
                carrierCode: cloudCarrierCode,
                payMode: pickupPlatform === 'yunyang' ? 'online' : pickupPayMode,
                printMode: pickupPrintMode,
                ...(pickupPrintMode === 'kuaimai' && cloudKuaiMaiSn.trim() ? { kuaimaiSn: cloudKuaiMaiSn.trim() } : {}),
                ...(cloudCargo.trim() ? { cargo: cloudCargo.trim() } : {}),
                ...(Number.isFinite(parsedWeight) && parsedWeight > 0 ? { weight: parsedWeight } : {}),
                ...(note.trim() ? { remark: note.trim(), note: note.trim() } : {}),
                autoShip: true,
                recMan: {
                    name: cloudRecName.trim(),
                    mobile: cloudRecMobile.trim(),
                    printAddr: cloudRecAddr.trim(),
                },
                ...(selectedWarehouse ? {
                    sendMan: {
                        name: selectedWarehouse.name,
                        mobile: selectedWarehouse.mobile,
                        printAddr: selectedWarehouse.address,
                    },
                } : {}),
            })
            const data = unwrapApiResponse(response) as any
            const tracking = data?.trackingNumber || data?.taskId || 'OK'
            const printOpts = {
                widthMm: data?.labelWidthMm || cloudPrint?.kuaimai?.labelWidthMm || 76,
                heightMm: data?.labelHeightMm || cloudPrint?.kuaimai?.labelHeightMm || 130,
                title: `${order.orderNumber || order.id} - ${tracking}`,
            }

            if (pickupPrintMode === 'browser' && data?.pickupLabel) {
                const opened = openPickupLabelPrintWindow(data.pickupLabel, printOpts)
                toast.success(
                    (opened
                        ? getText('merchant.orders.ship.pickupSuccess', 'Pickup order created ({tracking})')
                        : getText('merchant.orders.ship.browserPopupBlocked', 'Waybill created ({tracking}). Allow pop-ups or open Order Detail to print the waybill.'))
                        .replace('{tracking}', tracking)
                )
            } else if (pickupPrintMode === 'kuaimai' && data?.kuaimaiError && data?.pickupLabel) {
                openPickupLabelPrintWindow(data.pickupLabel, printOpts)
                toast.warning(
                    getText('merchant.orders.ship.kuaimaiFallbackToast', 'Waybill created ({tracking}), but KuaiMai push failed: {error}. Opened browser print preview.')
                        .replace('{tracking}', tracking)
                        .replace('{error}', String(data.kuaimaiError))
                )
            } else {
                toast.success(
                    getText('merchant.orders.ship.pickupSuccess', 'Pickup order created ({tracking})')
                        .replace('{tracking}', tracking)
                )
            }
            await Promise.all([
                queryClient.invalidateQueries({ queryKey: ['orders'] }),
                queryClient.invalidateQueries({ queryKey: ['order', order.id] }),
            ])
            onOpenChange(false)
            if (onSuccess) onSuccess()
        } catch (error: any) {
            const msg = error?.response?.data?.error?.message || error?.message || 'Pickup order failed'
            toast.error(msg)
        } finally {
            setCloudPrinting(false)
        }
    }

    const handleShip = async () => {
        if (isPickupMode) {
            await handlePickupPrintShip()
            return
        }
        if (isCloudPrintMode) {
            await handleCloudPrintShip()
            return
        }
        // An eSIM order is issued upstream: a note is all it takes, and the
        // carrier/tracking fields are not shown at all.
        if (!esim && (!carrier || !trackingNumber)) {
            toast.error(getText('merchant.orders.ship.errorEmpty', 'Please fill in both carrier and tracking number'))
            return
        }

        try {
            await fulfillOrderMutation.mutateAsync({
                id: order.id,
                data: {
                    ...(note.trim() ? { note: note.trim() } : {}),
                    ...(esim ? {} : {
                        carrier,
                        ...(resolvedCarrier?.code ? { carrierCode: resolvedCarrier.code } : {}),
                        trackingNumber,
                        ...(selectedTemplate ? { trackingUrl: selectedTemplate.replace('{trackingNumber}', encodeURIComponent(trackingNumber.trim().toUpperCase())) } : {}),
                    }),
                }
            })

            onOpenChange(false)
            if (onSuccess) onSuccess()
        } catch (error: any) {
            console.error('Fulfill order error:', error)
        }
    }

    return (
        <Dialog open={open} onOpenChange={onOpenChange}>
            <DialogContent className="sm:max-w-[560px] max-h-[90vh] overflow-y-auto">
                <DialogHeader>
                    <DialogTitle className="flex items-center gap-2">
                        {esim ? <Zap className="w-5 h-5 text-amber-600" /> : <Truck className="w-5 h-5 text-blue-600" />}
                        {esim ? getText('merchant.orders.ship.esimTitle', 'Issue eSIM manually') : getText('merchant.orders.ship.title', 'Ship Order')}
                    </DialogTitle>
                    <DialogDescription>
                        {esim
                            ? getText('merchant.orders.ship.esimDescription', 'Place the order with the supplier and issue this eSIM by hand. The action is written to the audit log.')
                            : getText('merchant.orders.ship.description', 'Enter shipping details to mark this order as shipped.')}
                    </DialogDescription>
                </DialogHeader>
                <div className="grid gap-4 py-4">
                    {unpaid ? (
                        <p className="rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-800">
                            {getText('merchant.orders.ship.unpaidWarning', 'This order has not been paid. Issuing it by hand will {effect}. The action is written to the audit log and the payment status is left as it is.')
                                .replace('{effect}', esim
                                    ? getText('merchant.orders.ship.unpaidEffectEsim', 'issue a real SIM without collecting payment (the supplier still charges for it)')
                                    : getText('merchant.orders.ship.unpaidEffectShipping', 'ship it without collecting payment'))}
                        </p>
                    ) : null}
                    <div className="grid gap-2">
                        <Label htmlFor="fulfillNote">{getText('merchant.orders.ship.note', 'Note')}</Label>
                        <Input
                            id="fulfillNote"
                            placeholder={getText('merchant.orders.ship.notePlaceholder', 'e.g. review SIM for a creator — not charged')}
                            value={note}
                            onChange={(e) => setNote(e.target.value)}
                            maxLength={500}
                            autoComplete="off"
                        />
                        {notePresets.length > 0 ? (
                            <div className="flex flex-wrap gap-1.5" data-testid="fulfill-note-presets">
                                <span className="w-full text-xs text-gray-400">
                                    {getText('merchant.orders.ship.notePresetsLabel', 'Common notes')}
                                </span>
                                {notePresets.map((preset) => (
                                    <button
                                        key={preset.key}
                                        type="button"
                                        data-testid="fulfill-note-preset"
                                        aria-pressed={note === preset.text}
                                        className="rounded-full border border-gray-200 bg-gray-50 px-2.5 py-1 text-left text-xs text-gray-700 transition-colors hover:border-blue-300 hover:bg-blue-50 hover:text-blue-800 aria-pressed:border-blue-500 aria-pressed:bg-blue-50 aria-pressed:text-blue-800"
                                        onClick={() => setNote(preset.text)}
                                    >
                                        {preset.text}
                                    </button>
                                ))}
                            </div>
                        ) : null}
                        <p className="text-xs text-gray-400">{getText('merchant.orders.ship.noteHint', 'Kept on the order; administrators only.')}</p>
                    </div>
                    {!esim && cloudPrint?.enabled ? (
                        <div className="grid grid-cols-3 gap-1 rounded-lg bg-slate-100 p-1">
                            <button
                                type="button"
                                onClick={() => setMode('pickup')}
                                className={`flex items-center justify-center gap-1 rounded-md px-2 py-1.5 text-xs font-medium transition-colors ${mode === 'pickup' ? 'bg-white text-blue-700 shadow-sm' : 'text-slate-600 hover:text-slate-900'}`}
                            >
                                <Package className="h-3.5 w-3.5 shrink-0" />
                                <span className="truncate">{getText('merchant.orders.ship.modePickup', 'Aggregated pickup')}</span>
                            </button>
                            <button
                                type="button"
                                onClick={() => setMode('cloud-print')}
                                className={`flex items-center justify-center gap-1 rounded-md px-2 py-1.5 text-xs font-medium transition-colors ${mode === 'cloud-print' ? 'bg-white text-blue-700 shadow-sm' : 'text-slate-600 hover:text-slate-900'}`}
                            >
                                <Printer className="h-3.5 w-3.5 shrink-0" />
                                <span className="truncate">{getText('merchant.orders.ship.modeCloudPrint', 'Cloud print e-waybill')}</span>
                            </button>
                            <button
                                type="button"
                                onClick={() => setMode('manual')}
                                className={`flex items-center justify-center gap-1 rounded-md px-2 py-1.5 text-xs font-medium transition-colors ${mode === 'manual' ? 'bg-white text-blue-700 shadow-sm' : 'text-slate-600 hover:text-slate-900'}`}
                            >
                                <Truck className="h-3.5 w-3.5 shrink-0" />
                                <span className="truncate">{getText('merchant.orders.ship.modeManual', 'Manual tracking')}</span>
                            </button>
                        </div>
                    ) : null}
                    {isPickupMode ? (
                        <>
                            {!pickupReadiness.ready ? (
                                <div className="rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-800 space-y-1">
                                    <p>
                                        {getText('merchant.orders.ship.pickupNotReady', 'Aggregated pickup setup is incomplete. Missing settings in Shipping plugin: {fields}.')
                                            .replace('{fields}', pickupReadiness.missingFields.join(', '))}
                                    </p>
                                </div>
                            ) : null}
                            <div className="grid grid-cols-2 gap-3">
                                <div className="grid min-w-0 gap-1.5">
                                    <Label htmlFor="pickupPlatform">聚合下单通道</Label>
                                    <select
                                        id="pickupPlatform"
                                        value={pickupPlatform}
                                        onChange={(e) => {
                                            const next = e.target.value === 'yunyang' ? 'yunyang' : 'kuaidi100'
                                            setPickupPlatform(next)
                                            saveShippingPrefs({ platform: next })
                                            setPickupChannelId('')
                                            setPickupQuotes([])
                                        }}
                                        className="h-9 w-full min-w-0 truncate rounded-md border border-input bg-background px-2.5 text-sm"
                                    >
                                        <option value="kuaidi100">快递100 聚合（韵达/圆通/中通）</option>
                                        {cloudPrint?.pickup?.yunyangReady ? (
                                            <option value="yunyang">云洋聚合（含京东/顺丰/韵达）</option>
                                        ) : null}
                                    </select>
                                </div>
                                <div className="grid min-w-0 gap-1.5">
                                    <Label htmlFor="pickupCarrier">{getText('merchant.orders.ship.carrier', 'Shipping Carrier')}</Label>
                                    <select
                                        id="pickupCarrier"
                                        value={cloudCarrierCode}
                                        onChange={(e) => {
                                            setCloudCarrierCode(e.target.value)
                                            saveShippingPrefs({ carrierCode: e.target.value })
                                            setPickupChannelId('')
                                        }}
                                        className="h-9 w-full min-w-0 truncate rounded-md border border-input bg-background px-2.5 text-sm"
                                    >
                                        {(cloudCarriers.length > 0 ? cloudCarriers : carrierCatalog).map((entry) => (
                                            <option key={entry.code} value={entry.code}>
                                                {carrierDisplayName(entry)}
                                            </option>
                                        ))}
                                    </select>
                                </div>
                            </div>
                            <div className="grid min-w-0 gap-1.5">
                                <Label htmlFor="pickupWarehouse">发货仓库 / 寄件地址</Label>
                                <select
                                    id="pickupWarehouse"
                                    value={selectedWarehouseId}
                                    onChange={(e) => {
                                        setSelectedWarehouseId(e.target.value)
                                        setPickupQuotes([])
                                        setPickupChannelId('')
                                    }}
                                    className="h-9 w-full min-w-0 truncate rounded-md border border-input bg-background px-2.5 text-sm"
                                >
                                    <option value="default">默认仓库（使用物流设置中的默认发件人）</option>
                                    {warehouses.map((w) => (
                                        <option key={w.id} value={w.id}>
                                            {w.label}（{w.name} · {w.mobile.slice(-4)}）
                                        </option>
                                    ))}
                                </select>
                                {selectedWarehouse ? (
                                    <p className="text-[11px] text-slate-500">
                                        {selectedWarehouse.name} {selectedWarehouse.mobile} · {selectedWarehouse.address}
                                    </p>
                                ) : null}
                            </div>
                            <div className="rounded-lg border border-slate-200/80 bg-slate-50/70 p-2.5 space-y-2">
                                <div className="flex items-center justify-between gap-2">
                                    <span className="text-xs font-medium text-slate-600">
                                        {pickupPlatform === 'yunyang' ? '云洋各家实时报价（点击选用）' : '快递100 实时报价（点击选用）'}
                                    </span>
                                    <Button
                                        type="button"
                                        variant="outline"
                                        size="sm"
                                        className="h-7 px-2.5 text-xs"
                                        disabled={!cloudRecAddr.trim() || pickupQuotesLoading}
                                        onClick={() => void fetchPickupQuotes()}
                                    >
                                        {pickupQuotesLoading ? <Loader2 className="mr-1 h-3 w-3 animate-spin" /> : null}
                                        {pickupQuotesLoading ? '查价中...' : '查各家报价'}
                                    </Button>
                                </div>
                                {pickupQuotes.length > 0 ? (
                                    <div className="grid grid-cols-2 gap-1.5 sm:grid-cols-4">
                                        {pickupQuotes.map((q, idx) => {
                                            const active = cloudCarrierCode === q.carrierCode && (!q.channelId || pickupChannelId === q.channelId)
                                            return (
                                                <button
                                                    key={`${q.carrierCode}-${q.channelId || idx}`}
                                                    type="button"
                                                    disabled={!q.available}
                                                    onClick={() => {
                                                        setCloudCarrierCode(q.carrierCode)
                                                        saveShippingPrefs({ carrierCode: q.carrierCode, platform: pickupPlatform })
                                                        setPickupChannelId(q.channelId || '')
                                                    }}
                                                    className={`rounded-md border px-2 py-1.5 text-left text-xs transition-colors ${
                                                        !q.available
                                                            ? 'cursor-not-allowed border-slate-200 bg-slate-100/70 text-slate-400'
                                                            : active
                                                                ? 'border-blue-500 bg-blue-50 text-blue-800'
                                                                : 'border-slate-200 bg-white text-slate-700 hover:border-blue-300'
                                                    }`}
                                                >
                                                    <div className="truncate font-medium">{q.carrierName}</div>
                                                    {q.available && q.price !== null ? (
                                                        <div className="font-semibold text-blue-600">¥{q.price.toFixed(2)}</div>
                                                    ) : (
                                                        <div className="truncate text-[10px] text-slate-400">{q.error || '不可用'}</div>
                                                    )}
                                                </button>
                                            )
                                        })}
                                    </div>
                                ) : null}
                            </div>
                            {pickupPlatform === 'kuaidi100' ? (
                                <div className="grid min-w-0 gap-1.5">
                                    <Label htmlFor="pickupPayMode">{getText('merchant.orders.ship.pickupPayModeLabel', 'Settlement mode')}</Label>
                                    <select
                                        id="pickupPayMode"
                                        value={pickupPayMode}
                                        onChange={(e) => {
                                            const next = e.target.value as 'online' | 'offline'
                                            setPickupPayMode(next)
                                            saveShippingPrefs({ payMode: next })
                                        }}
                                        className="h-9 w-full min-w-0 truncate rounded-md border border-input bg-background px-2.5 text-sm"
                                    >
                                        <option value="offline">{getText('merchant.orders.ship.pickupPayOffline', 'Offline pay (courier collects)')}</option>
                                        <option value="online">{getText('merchant.orders.ship.pickupPayOnline', 'Online pay (Kuaidi100 balance)')}</option>
                                    </select>
                                </div>
                            ) : null}
                            <div className={pickupPrintMode === 'kuaimai' ? 'grid grid-cols-2 gap-3' : 'grid gap-1.5'}>
                                <div className="grid min-w-0 gap-1.5">
                                    <Label htmlFor="pickupPrintMode">{getText('merchant.orders.ship.printChannelLabel', 'Print channel')}</Label>
                                    <select
                                        id="pickupPrintMode"
                                        value={pickupPrintMode}
                                        onChange={(e) => {
                                            const next = e.target.value as 'kuaimai' | 'browser' | 'none'
                                            setPickupPrintMode(next)
                                            saveShippingPrefs({ printMode: next })
                                        }}
                                        className="h-9 w-full min-w-0 truncate rounded-md border border-input bg-background px-2.5 text-sm"
                                    >
                                        <option value="kuaimai">{getText('merchant.orders.ship.printChannelKuaiMai', 'KuaiMai cloud printer (E31G)')}</option>
                                        <option value="browser">{getText('merchant.orders.ship.printChannelBrowser', 'Browser print (any USB/BT printer)')}</option>
                                        <option value="none">{getText('merchant.orders.ship.pickupPrintNone', 'No label print (order pickup only)')}</option>
                                    </select>
                                </div>
                                {pickupPrintMode === 'kuaimai' ? (
                                    <div className="grid min-w-0 gap-1.5">
                                        <Label htmlFor="pickupKuaiMaiSn">{getText('merchant.orders.ship.kuaimaiSnLabel', 'KuaiMai Printer SN')}</Label>
                                        <Input
                                            id="pickupKuaiMaiSn"
                                            value={cloudKuaiMaiSn}
                                            onChange={(e) => setCloudKuaiMaiSn(e.target.value)}
                                            placeholder="E31G SN"
                                            autoComplete="off"
                                            className="w-full min-w-0"
                                        />
                                    </div>
                                ) : null}
                            </div>
                            <div className="grid grid-cols-2 gap-3">
                                <div className="grid gap-1.5">
                                    <Label htmlFor="pickupRecName">{getText('merchant.orders.ship.cloudPrintRecipientName', 'Recipient name')}</Label>
                                    <Input id="pickupRecName" value={cloudRecName} onChange={(e) => setCloudRecName(e.target.value)} autoComplete="off" />
                                </div>
                                <div className="grid gap-1.5">
                                    <Label htmlFor="pickupRecMobile">{getText('merchant.orders.ship.cloudPrintRecipientMobile', 'Recipient phone')}</Label>
                                    <Input id="pickupRecMobile" value={cloudRecMobile} onChange={(e) => setCloudRecMobile(e.target.value)} autoComplete="off" />
                                </div>
                            </div>
                            <div className="grid gap-1.5">
                                <Label htmlFor="pickupRecAddr">{getText('merchant.orders.ship.cloudPrintRecipientAddress', 'Recipient address')}</Label>
                                <Input id="pickupRecAddr" value={cloudRecAddr} onChange={(e) => setCloudRecAddr(e.target.value)} autoComplete="off" />
                            </div>
                            <div className="grid grid-cols-3 gap-3">
                                <div className="col-span-2 grid gap-1.5">
                                    <Label htmlFor="pickupCargo">{getText('merchant.orders.ship.cloudPrintCargo', 'Cargo description')}</Label>
                                    <Input id="pickupCargo" value={cloudCargo} onChange={(e) => setCloudCargo(e.target.value)} autoComplete="off" />
                                </div>
                                <div className="grid gap-1.5">
                                    <Label htmlFor="pickupWeight">{getText('merchant.orders.ship.pickupWeightLabel', 'Weight (kg)')}</Label>
                                    <Input id="pickupWeight" type="number" step="0.1" min={0.1} max={100} value={pickupWeightKg} onChange={(e) => setPickupWeightKg(e.target.value)} />
                                </div>
                            </div>
                        </>
                    ) : isCloudPrintMode ? (
                        <>
                            <div className="grid min-w-0 gap-1.5">
                                <Label htmlFor="cloudPrintChannel">{getText('merchant.orders.ship.printChannelLabel', 'Print channel')}</Label>
                                <select
                                    id="cloudPrintChannel"
                                    value={cloudPrintMode}
                                    onChange={(e) => setCloudPrintMode(e.target.value as WaybillPrintMode)}
                                    className="h-9 w-full min-w-0 truncate rounded-md border border-input bg-background px-2.5 text-sm"
                                >
                                    <option value="kuaimai">{getText('merchant.orders.ship.printChannelKuaiMai', 'KuaiMai cloud printer (E31G)')}</option>
                                    <option value="browser">{getText('merchant.orders.ship.printChannelBrowser', 'Browser print (any USB/BT printer)')}</option>
                                    <option value="kuaidi100_cloud">{getText('merchant.orders.ship.printChannelKuaidi100', 'Kuaidi100 cloud printer (siid)')}</option>
                                </select>
                            </div>
                            {!activeChannelReadiness.ready ? (
                                <div className="rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-800 space-y-1">
                                    <p>
                                        {getText('merchant.orders.ship.cloudPrintNotReady', 'Cloud printer setup is incomplete. Missing settings in Shipping plugin: {fields}.')
                                            .replace('{fields}', activeChannelReadiness.missingFields.join(', '))}
                                    </p>
                                </div>
                            ) : null}
                            <div className={cloudPrintMode === 'browser' ? 'grid gap-1.5' : 'grid grid-cols-2 gap-3'}>
                                <div className="grid min-w-0 gap-1.5">
                                    <Label htmlFor="cloudCarrier">{getText('merchant.orders.ship.carrier', 'Shipping Carrier')}</Label>
                                    <select
                                        id="cloudCarrier"
                                        value={cloudCarrierCode}
                                        onChange={(e) => setCloudCarrierCode(e.target.value)}
                                        className="h-9 w-full min-w-0 truncate rounded-md border border-input bg-background px-2.5 text-sm"
                                    >
                                        {(cloudCarriers.length > 0 ? cloudCarriers : carrierCatalog).map((entry) => {
                                            const configured = cloudPrint?.carrierProfiles?.[entry.code]?.configured
                                            return (
                                                <option key={entry.code} value={entry.code}>
                                                    {carrierDisplayName(entry)}{configured ? ' ✓' : ''}
                                                </option>
                                            )
                                        })}
                                    </select>
                                </div>
                                {cloudPrintMode === 'kuaimai' ? (
                                    <div className="grid gap-1.5">
                                        <Label htmlFor="cloudKuaiMaiSn">{getText('merchant.orders.ship.kuaimaiSnLabel', 'KuaiMai Printer SN')}</Label>
                                        <Input
                                            id="cloudKuaiMaiSn"
                                            value={cloudKuaiMaiSn}
                                            onChange={(e) => setCloudKuaiMaiSn(e.target.value)}
                                            placeholder="E31G SN"
                                            autoComplete="off"
                                        />
                                    </div>
                                ) : cloudPrintMode === 'kuaidi100_cloud' ? (
                                    <div className="grid gap-1.5">
                                        <Label htmlFor="cloudSiid">{getText('merchant.orders.ship.cloudPrintPrinter', 'Cloud Printer (siid)')}</Label>
                                        <Input
                                            id="cloudSiid"
                                            value={cloudSiid}
                                            onChange={(e) => setCloudSiid(e.target.value)}
                                            placeholder="siid"
                                            autoComplete="off"
                                        />
                                    </div>
                                ) : null}
                            </div>
                            <div className="grid grid-cols-2 gap-3">
                                <div className="grid gap-1.5">
                                    <Label htmlFor="cloudRecName">{getText('merchant.orders.ship.cloudPrintRecipientName', 'Recipient name')}</Label>
                                    <Input id="cloudRecName" value={cloudRecName} onChange={(e) => setCloudRecName(e.target.value)} autoComplete="off" />
                                </div>
                                <div className="grid gap-1.5">
                                    <Label htmlFor="cloudRecMobile">{getText('merchant.orders.ship.cloudPrintRecipientMobile', 'Recipient phone')}</Label>
                                    <Input id="cloudRecMobile" value={cloudRecMobile} onChange={(e) => setCloudRecMobile(e.target.value)} autoComplete="off" />
                                </div>
                            </div>
                            <div className="grid gap-1.5">
                                <Label htmlFor="cloudRecAddr">{getText('merchant.orders.ship.cloudPrintRecipientAddress', 'Recipient address')}</Label>
                                <Input id="cloudRecAddr" value={cloudRecAddr} onChange={(e) => setCloudRecAddr(e.target.value)} autoComplete="off" />
                            </div>
                            <div className="grid grid-cols-3 gap-3">
                                <div className="col-span-2 grid gap-1.5">
                                    <Label htmlFor="cloudCargo">{getText('merchant.orders.ship.cloudPrintCargo', 'Cargo description')}</Label>
                                    <Input id="cloudCargo" value={cloudCargo} onChange={(e) => setCloudCargo(e.target.value)} autoComplete="off" />
                                </div>
                                <div className="grid gap-1.5">
                                    <Label htmlFor="cloudCount">{getText('merchant.orders.ship.cloudPrintCount', 'Parcel count')}</Label>
                                    <Input id="cloudCount" type="number" min={1} max={99} value={cloudCount} onChange={(e) => setCloudCount(e.target.value)} />
                                </div>
                            </div>
                        </>
                    ) : !esim ? (
                        <>
                    <div className="grid gap-2">
                        <Label htmlFor="carrier">{getText('merchant.orders.ship.carrier', 'Shipping Carrier')}</Label>
                        <div className="relative">
                            <Input
                                id="carrier"
                                placeholder={getText('merchant.orders.shipDialog.carrierExample', 'e.g. FedEx, UPS, SF Express')}
                                value={carrier}
                                onChange={(e) => {
                                    setCarrier(e.target.value)
                                    setSelected(null)
                                    setDetected(null)
                                    carrierTouched.current = Boolean(e.target.value.trim())
                                    setPickerOpen(true)
                                }}
                                autoComplete="off"
                            />
                            {carrierCatalog.length > 0 ? (
                                <button
                                    type="button"
                                    aria-label={getText('merchant.orders.ship.pickCarrier', 'Pick a carrier')}
                                    className="absolute right-2 top-1/2 -translate-y-1/2 rounded-md p-1 text-gray-400 hover:bg-gray-100 hover:text-gray-600"
                                    onClick={() => setPickerOpen((prev) => !prev)}
                                >
                                    <ChevronDown className="h-4 w-4" />
                                </button>
                            ) : null}
                            {pickerOpen && carrierCatalog.length > 0 ? (
                                <div className="absolute z-50 mt-1 max-h-56 w-full overflow-y-auto rounded-md border border-gray-200 bg-white shadow-lg">
                                    {filteredCarriers.length === 0 ? (
                                        <p className="px-3 py-2 text-xs text-gray-400">
                                            {getText('merchant.orders.ship.noCarrierMatch', 'No matching carrier — keep typing or use a custom name')}
                                        </p>
                                    ) : filteredCarriers.map((entry) => (
                                        <button
                                            key={entry.code}
                                            type="button"
                                            className="flex w-full items-center justify-between px-3 py-2 text-left text-sm hover:bg-blue-50"
                                            onClick={() => pickCarrier(entry)}
                                        >
                                            <span className="font-medium text-gray-900">{carrierDisplayName(entry)}</span>
                                            {entry.code === resolvedCarrier?.code ? (
                                                <span className="text-[10px] font-bold uppercase text-blue-600">
                                                    {getText('merchant.orders.ship.selected', 'Selected')}
                                                </span>
                                            ) : null}
                                        </button>
                                    ))}
                                </div>
                            ) : null}
                        </div>
                        {carrierCatalog.length > 0 ? (
                            <p className="text-xs text-gray-400">
                                {getText('merchant.orders.ship.pickHint', 'Pick a carrier from the dropdown or type a custom name.')}
                            </p>
                        ) : null}
                    </div>
                    <div className="grid gap-2">
                        <Label htmlFor="trackingNumber">{getText('merchant.orders.ship.trackingNumber', 'Tracking Number')}</Label>
                        <Input
                            id="trackingNumber"
                            placeholder={getText('merchant.orders.shipDialog.enterTrackingNumber', 'Enter tracking number')}
                            value={trackingNumber}
                            onChange={(e) => setTrackingNumber(e.target.value)}
                            autoComplete="off"
                        />
                        {detected ? (
                            <p className="flex items-center gap-1.5 text-xs font-medium text-emerald-600">
                                <ScanSearch className="h-3.5 w-3.5" />
                                {getText('merchant.orders.ship.detected', 'Detected carrier')}: {detected.name}
                            </p>
                        ) : null}
                    </div>
                        </>
                    ) : null}
                </div>
                <DialogFooter>
                    <Button variant="outline" onClick={() => onOpenChange(false)} disabled={submitting}>
                        {getText('common.actions.cancel', 'Cancel')}
                    </Button>
                    <Button
                        onClick={handleShip}
                        disabled={submitting || (isCloudPrintMode && !activeChannelReadiness.ready) || (isPickupMode && !pickupReadiness.ready)}
                        className={esim ? 'bg-amber-600 hover:bg-amber-700' : 'bg-blue-600 hover:bg-blue-700'}
                    >
                        {submitting
                            ? getText('common.actions.processing', 'Processing...')
                            : esim
                                ? getText('merchant.orders.ship.esimConfirm', 'Confirm — issue eSIM')
                                : isPickupMode
                                    ? getText('merchant.orders.ship.pickupConfirm', 'Book Pickup & Print')
                                    : isCloudPrintMode
                                        ? getText('merchant.orders.ship.cloudPrintConfirm', 'Print Waybill & Ship')
                                        : getText('merchant.orders.ship.confirm', 'Confirm Shipment')}
                    </Button>
                </DialogFooter>
            </DialogContent>
        </Dialog>
    )
}
